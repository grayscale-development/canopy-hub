// Page loads and snapshot reads stay at 3s. A full underwriting variant
// build measures 156-169s, so a slow refresh is 10 minutes.
export const REFRESH_SLOW_MS = 600_000;

export function isRefreshSlow(durationMs: number): boolean {
  return durationMs > REFRESH_SLOW_MS;
}
