import { retryInternalCall, type RetryClock } from "./sync-retry.ts";
import { delayBeforeNextHop, sanitizeTraceHops, TRACE_WINDOW_MS } from "./trace-budget.ts";
import type { LogFn } from "./sync-handoff.ts";
import { errorFromSyncResponse } from "./ingest-log.ts";

export interface InternalCallClock extends RetryClock {
  now: () => number;
}

export async function ensureInternalResponseOk(res: Response, errorPrefix: string): Promise<void> {
  if (res.ok) return;
  const text = await res.text();
  throw Object.assign(new Error(`${errorPrefix}: ${errorFromSyncResponse(text, res.status)}`), {
    status: res.status,
  });
}

// The same array is shared with a fallback hand-off, including failed attempts.
export async function postInternalCall(
  body: Record<string, unknown>,
  traceHops: number[],
  send: (body: Record<string, unknown>) => Promise<void>,
  log: LogFn,
  clock: Partial<InternalCallClock> = {},
): Promise<void> {
  const now = clock.now ?? Date.now;
  const sleep = clock.sleep ?? ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  await retryInternalCall(async () => {
    const current = now();
    const recent = sanitizeTraceHops(traceHops, current);
    const delayMs = Math.min(delayBeforeNextHop(recent, current), TRACE_WINDOW_MS + 2_000);
    if (delayMs > 0) {
      log("info", "data-sync pacing internal call", { delayMs });
      await sleep(delayMs);
    }
    const callTime = now();
    const updated = sanitizeTraceHops([...recent, callTime], callTime);
    traceHops.splice(0, traceHops.length, ...updated);
    await send({ ...body, traceHops: [...traceHops] });
  }, { sleep, random: clock.random }, (details) => {
    log("warn", "data-sync retrying internal call", details);
  });
}
