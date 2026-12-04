import { isRefreshSlow } from "./dashboard-alerts.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (actual !== expected) {
    throw new Error(`Expected ${expected}, got ${actual}`);
  }
}

Deno.test("refresh alerts wait past a normal morning refresh", () => {
  assertEquals(isRefreshSlow(5_800), false);
  assertEquals(isRefreshSlow(169_000), false);
  assertEquals(isRefreshSlow(600_000), false);
  assertEquals(isRefreshSlow(600_001), true);
});
