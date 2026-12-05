import { getServiceClient } from "../_shared/db.ts";
import { getEnv } from "../_shared/env.ts";
import { log } from "../_shared/logger.ts";
import type { DispatchFailure } from "../_shared/types.ts";
import { errorFromSyncResponse } from "../_shared/ingest-log.ts";
import { jsonResponse } from "../_shared/utils.ts";
import { dispatchBodyWithTrace } from "../_shared/trace-budget.ts";
import type { Env } from "../_shared/env.ts";
import {
  canAdvanceAfterFailedStart,
  nextAfterFailedStart,
  parseDispatchMode,
  planMorningDispatch,
  planWatchdogOrHold,
  SYNC_RUN_LOOKBACK_MS,
  type DispatchPlan,
  type PlannedStart,
} from "../_shared/sync-dispatch.ts";

interface DispatchSourceConfig {
  id: string;
  source_key: string;
  is_enabled: boolean;
}

function getErrorMessage(err: unknown): string {
  if (err instanceof Error) return err.message;
  if (typeof err === "string") return err;
  return "Unknown error";
}

function getRawClient() {
  return (getServiceClient() as any).schema("raw");
}

function assertSchedulerBearer(req: Request, env: Env): void {
  const auth = req.headers.get("authorization") ?? "";
  const internalExpected = `Bearer ${env.INTERNAL_FUNCTION_BEARER_TOKEN}`;
  const serviceRoleExpected = `Bearer ${env.SUPABASE_SERVICE_ROLE_KEY}`;

  if (auth === internalExpected || auth === serviceRoleExpected) {
    return;
  }

  throw new Response(
    JSON.stringify({ error: "Unauthorized" }),
    {
      status: 401,
      headers: { "content-type": "application/json" },
    },
  );
}

async function runWithConcurrency<T>(
  items: T[],
  concurrency: number,
  worker: (item: T) => Promise<void>,
): Promise<void> {
  const workers: Promise<void>[] = [];
  const queue = [...items];

  const run = async () => {
    while (queue.length > 0) {
      const item = queue.shift();
      if (!item) return;
      await worker(item);
    }
  };

  for (let i = 0; i < Math.max(1, concurrency); i++) {
    workers.push(run());
  }

  await Promise.all(workers);
}

async function parseBody(req: Request): Promise<unknown> {
  const text = await req.text();
  if (!text.trim()) return {};
  return JSON.parse(text);
}

Deno.serve(async (req) => {
  if (req.method !== "POST") {
    return jsonResponse({ error: "Method not allowed" }, 405);
  }

  let env: Env;
  try {
    env = getEnv();
  } catch (err) {
    return jsonResponse({ error: getErrorMessage(err) }, 500);
  }

  try {
    assertSchedulerBearer(req, env);
  } catch (err) {
    if (err instanceof Response) return err;
    return jsonResponse({ error: getErrorMessage(err) }, 401);
  }

  let body: unknown;
  try {
    body = await parseBody(req);
  } catch {
    return jsonResponse({ error: "Invalid JSON body" }, 400);
  }

  const parsedMode = parseDispatchMode(body);
  if (!parsedMode.ok) {
    return jsonResponse({ error: parsedMode.error }, 400);
  }

  const supabase = getServiceClient();

  const { data, error } = await supabase
    .from("source_configs")
    .select("id,source_key,is_enabled")
    .eq("is_enabled", true)
    .order("source_key", { ascending: true });

  if (error) {
    return jsonResponse({ error: `Unable to load enabled source configs: ${error.message}` }, 500);
  }

  const sourceConfigs = (data ?? []) as DispatchSourceConfig[];
  const byId = new Map(sourceConfigs.map((source) => [source.id, source]));
  const failures: DispatchFailure[] = [];
  let dispatched = 0;
  const now = new Date();

  let plan: DispatchPlan<DispatchSourceConfig>;
  if (parsedMode.mode === "watchdog") {
    const { data: runRows, error: runError } = await getRawClient()
      .from("sync_runs")
      .select("source_config_id,status,started_at")
      .gte("started_at", new Date(now.getTime() - SYNC_RUN_LOOKBACK_MS).toISOString());

    if (runError) {
      return jsonResponse(
        { error: `Unable to load today's sync runs: ${runError.message}` },
        500,
      );
    }

    const decision = planWatchdogOrHold(sourceConfigs, runRows ?? [], now);
    if (decision.hold) {
      log("info", "chain alive", {
        mode: "watchdog",
        totalFound: sourceConfigs.length,
      });
      return jsonResponse({
        mode: "watchdog",
        totalConfigsFound: sourceConfigs.length,
        totalDispatched: 0,
        dispatchFailures: [],
      });
    }
    plan = decision.plan;
  } else {
    plan = planMorningDispatch(sourceConfigs);
  }

  const endpoint = `${env.SUPABASE_URL}/functions/v1/data-sync`;
  const traceHops: number[] = [];

  const postDataSync = async (
    source: DispatchSourceConfig,
    queue: string[],
  ): Promise<"started" | "rejected" | "unknown"> => {
    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          apikey: env.SUPABASE_ANON_KEY,
          authorization: `Bearer ${env.INTERNAL_FUNCTION_BEARER_TOKEN}`,
        },
        body: JSON.stringify(dispatchBodyWithTrace(
          queue.length > 0
            ? { sourceConfigId: source.id, startAt: 0, queue }
            : { sourceConfigId: source.id, startAt: 0 },
          traceHops,
          Date.now(),
        )),
      });

      if (!res.ok) {
        const text = await res.text();
        failures.push({
          sourceConfigId: source.id,
          sourceKey: source.source_key,
          status: res.status,
          error: errorFromSyncResponse(text, res.status),
        });
        return canAdvanceAfterFailedStart(res.status) ? "rejected" : "unknown";
      }

      dispatched += 1;
      return "started";
    } catch (err) {
      failures.push({
        sourceConfigId: source.id,
        sourceKey: source.source_key,
        error: getErrorMessage(err),
      });
      return "unknown";
    }
  };

  await runWithConcurrency(
    plan.concurrent,
    env.DISPATCH_CONCURRENCY,
    async (start: PlannedStart<DispatchSourceConfig>) => {
      await postDataSync(start.source, start.queue);
    },
  );

  let chained: PlannedStart<DispatchSourceConfig> | null = plan.chained;
  while (chained) {
    const result = await postDataSync(chained.source, chained.queue);
    if (result !== "rejected") break;
    chained = nextAfterFailedStart(chained, byId);
  }

  log("info", "data-sync-dispatch completed", {
    mode: plan.mode,
    totalFound: sourceConfigs.length,
    totalDispatched: dispatched,
    failureCount: failures.length,
    chainedSourceKey: plan.chained?.source.source_key ?? null,
    chainedQueueLength: plan.chained?.queue.length ?? 0,
  });

  return jsonResponse({
    mode: plan.mode,
    totalConfigsFound: sourceConfigs.length,
    totalDispatched: dispatched,
    dispatchFailures: failures,
  });
});
