// Page loads and snapshot reads stay at 3s. A normal department refresh
// is already longer than that, so a slow refresh is a separate bar.
export const REFRESH_SLOW_MS = 120_000;

export function isRefreshSlow(durationMs: number): boolean {
  return durationMs > REFRESH_SLOW_MS;
}
