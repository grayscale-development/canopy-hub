import {
  queueSkippingFinishedToday,
  type SyncRunToday,
} from "./sync-dispatch.ts";

export type LogFn = (
  level: "info" | "warn" | "error",
  message: string,
  context?: Record<string, unknown>,
) => void;

export type PostNextFn = (
  sourceConfigId: string,
  queue: string[],
) => Promise<void>;

export type TerminalRunStatus = "success" | "partial" | "failed";

export function isTerminalRunStatus(status: string): status is TerminalRunStatus {
  return status === "success" || status === "partial" || status === "failed";
}

export interface HandoffInput {
  status: string;
  queue: string[];
  runId: string;
  fromSourceKey: string;
  reason: "success" | "partial" | "continue_run_failed" | "outer_catch";
}

export async function finishFailedContinuation(deps: {
  persist: () => Promise<void>;
  alert: () => Promise<void>;
  handoff: () => Promise<void>;
  onError: (step: "persist" | "alert", error: unknown) => void;
}): Promise<void> {
  try {
    await deps.persist();
  } catch (err) {
    deps.onError("persist", err);
  }
  try {
    await deps.alert();
  } catch (err) {
    deps.onError("alert", err);
  }
  await deps.handoff();
}

export function createQueueHandoff(deps: {
  postNext: PostNextFn;
  log: LogFn;
  runsToday?: () => Promise<SyncRunToday[]>;
  now?: () => Date;
}) {
  let handedOff = false;

  const handoffIfTerminal = async (input: HandoffInput): Promise<void> => {
    if (handedOff) return;
    if (!isTerminalRunStatus(input.status)) return;
    if (!input.queue.length) return;
    handedOff = true;

    let queue = input.queue;
    let nextSourceConfigId = queue[0] ?? "";
    try {
      if (deps.runsToday) {
        const runs = await deps.runsToday();
        queue = queueSkippingFinishedToday(queue, runs, deps.now?.() ?? new Date());
      }
      if (!queue.length) {
        deps.log("info", "data-sync queue hand-off skipped finished sources", {
          runId: input.runId,
          fromSourceKey: input.fromSourceKey,
          nextSourceConfigId: null,
          remainingQueueLength: 0,
          reason: input.reason,
          status: input.status,
        });
        return;
      }
      const [next, ...rest] = queue;
      nextSourceConfigId = next;
      await deps.postNext(next, rest);
      deps.log("info", "data-sync queued next source", {
        runId: input.runId,
        fromSourceKey: input.fromSourceKey,
        nextSourceConfigId,
        remainingQueueLength: rest.length,
        reason: input.reason,
        status: input.status,
      });
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      deps.log("error", "data-sync queue hand-off failed", {
        runId: input.runId,
        fromSourceKey: input.fromSourceKey,
        nextSourceConfigId,
        remainingQueueLength: Math.max(queue.length - 1, 0),
        reason: input.reason,
        error: message,
      });
    }
  };

  return {
    handoffIfTerminal,
    get didHandoff() {
      return handedOff;
    },
  };
}
