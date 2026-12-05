import {
  orderWatchdogSources,
  partitionSources,
  type SyncSource,
} from "./sync-sources.ts";

export type DispatchMode = "dispatch" | "watchdog";

// A 5xx or transport failure can arrive after the source started. Starting
// the next source then could run it alongside an already-accepted chain.
export function canAdvanceAfterFailedStart(status: number | null): boolean {
  return status !== null && [400, 401, 403, 404, 409, 422, 429].includes(status);
}

export interface PlannedStart<T extends SyncSource = SyncSource> {
  source: T;
  queue: string[];
}

export interface DispatchPlan<T extends SyncSource = SyncSource> {
  mode: DispatchMode;
  concurrent: PlannedStart<T>[];
  chained: PlannedStart<T> | null;
}

export interface SyncRunToday {
  source_config_id: string | null;
  status: string;
  started_at: string;
}

export function parseDispatchMode(body: unknown): {
  ok: true;
  mode: DispatchMode;
} | { ok: false; error: string } {
  if (body === undefined || body === null || body === "") {
    return { ok: true, mode: "dispatch" };
  }
  if (typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "mode body must be an object" };
  }
  const mode = (body as { mode?: unknown }).mode;
  if (mode === undefined || mode === null || mode === "") {
    return { ok: true, mode: "dispatch" };
  }
  if (mode === "dispatch" || mode === "watchdog") {
    return { ok: true, mode };
  }
  return { ok: false, error: 'mode must be "watchdog" or omitted' };
}

export function calendarDateInZone(now: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(now);
}

export function runIsOnDenverDate(startedAt: string, denverDate: string): boolean {
  const started = new Date(startedAt);
  if (Number.isNaN(started.getTime())) return false;
  return calendarDateInZone(started, "America/Denver") === denverDate;
}

export const SYNC_RUN_LOOKBACK_MS = 36 * 60 * 60 * 1000;
export const WATCHDOG_CHAIN_ALIVE_MS = 30 * 60 * 1000;

export function sourceIdsRunningOrSucceededToday(
  runsToday: SyncRunToday[],
  now: Date = new Date(),
): Set<string> {
  const denverDate = calendarDateInZone(now, "America/Denver");
  const skip = new Set<string>();
  for (const run of runsToday) {
    if (!run.source_config_id) continue;
    if (run.status !== "running" && run.status !== "success") continue;
    if (!runIsOnDenverDate(run.started_at, denverDate)) continue;
    skip.add(run.source_config_id);
  }
  return skip;
}

export function sourcesNeedingWatchdog<T extends SyncSource>(
  sources: T[],
  runsToday: SyncRunToday[],
  now: Date = new Date(),
): T[] {
  const skip = sourceIdsRunningOrSucceededToday(runsToday, now);
  return sources.filter((source) => !skip.has(source.id));
}

export function queueSkippingFinishedToday(
  queue: string[],
  runsToday: SyncRunToday[],
  now: Date = new Date(),
): string[] {
  const skip = sourceIdsRunningOrSucceededToday(runsToday, now);
  return queue.filter((id) => !skip.has(id));
}

export function watchdogChainIsAlive(
  runs: SyncRunToday[],
  now: Date = new Date(),
): boolean {
  const earliest = now.getTime() - WATCHDOG_CHAIN_ALIVE_MS;
  const latest = now.getTime();
  return runs.some((run) => {
    if (run.status !== "running") return false;
    const started = new Date(run.started_at).getTime();
    return !Number.isNaN(started) && started >= earliest && started <= latest;
  });
}

export function planWatchdogOrHold<T extends SyncSource>(
  sources: T[],
  runsToday: SyncRunToday[],
  now: Date = new Date(),
): { hold: true } | { hold: false; plan: DispatchPlan<T> } {
  if (watchdogChainIsAlive(runsToday, now)) {
    return { hold: true };
  }
  return { hold: false, plan: planWatchdogDispatch(sources, runsToday, now) };
}

function asChainedStart<T extends SyncSource>(sources: T[]): PlannedStart<T> | null {
  if (!sources.length) return null;
  const [first, ...rest] = sources;
  return { source: first, queue: rest.map((source) => source.id) };
}

export function planMorningDispatch<T extends SyncSource>(sources: T[]): DispatchPlan<T> {
  const { light, heavy } = partitionSources(sources);
  return {
    mode: "dispatch",
    concurrent: light.map((source) => ({ source, queue: [] })),
    chained: asChainedStart(heavy),
  };
}

export function planWatchdogDispatch<T extends SyncSource>(
  sources: T[],
  runsToday: SyncRunToday[],
  now: Date = new Date(),
): DispatchPlan<T> {
  const remaining = orderWatchdogSources(sourcesNeedingWatchdog(sources, runsToday, now));
  return {
    mode: "watchdog",
    concurrent: [],
    chained: asChainedStart(remaining),
  };
}

export function nextAfterFailedStart<T extends SyncSource>(
  current: PlannedStart<T>,
  byId: Map<string, T>,
): PlannedStart<T> | null {
  for (let i = 0; i < current.queue.length; i++) {
    const candidate = byId.get(current.queue[i]);
    if (candidate) {
      return { source: candidate, queue: current.queue.slice(i + 1) };
    }
  }
  return null;
}
