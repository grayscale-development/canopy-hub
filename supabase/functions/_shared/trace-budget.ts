export const TRACE_HOP_BUDGET = 20;
export const TRACE_WINDOW_MS = 60_000;
export const MAX_TRACE_HOPS = 50;
const TRACE_PAD_MS = 250;

export function sanitizeTraceHops(value: unknown, now: number): number[] {
  if (!Array.isArray(value) || value.length > MAX_TRACE_HOPS) return [];
  return value
    .filter((hop): hop is number =>
      typeof hop === "number" && Number.isFinite(hop) &&
      hop >= now - TRACE_WINDOW_MS && hop <= now + 5_000
    )
    .map((hop) => Math.min(hop, now))
    .sort((a, b) => a - b);
}

// Call synchronously immediately before fetch; every dispatch start, including
// failed starts, contributes to the same trace shared by the chained source.
export function dispatchBodyWithTrace(
  body: Record<string, unknown>,
  traceHops: number[],
  now: number,
): Record<string, unknown> {
  const recent = sanitizeTraceHops(traceHops, now);
  recent.push(now);
  traceHops.splice(0, traceHops.length, ...recent.slice(-MAX_TRACE_HOPS));
  return { ...body, traceHops: [...traceHops] };
}

export function delayBeforeNextHop(
  hops: number[],
  now: number,
  budget = TRACE_HOP_BUDGET,
  windowMs = TRACE_WINDOW_MS,
): number {
  // A small clock skew can put an earlier hop in the future on this instance.
  const recent = hops.filter((hop) => hop >= now - windowMs)
    .map((hop) => Math.min(hop, now)).sort((a, b) => a - b);
  if (recent.length < budget) return 0;
  return Math.max(0, recent[recent.length - budget] + windowMs + TRACE_PAD_MS - now);
}
