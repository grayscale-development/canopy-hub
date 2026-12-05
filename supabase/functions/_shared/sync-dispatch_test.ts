import {
  canAdvanceAfterFailedStart,
  nextAfterFailedStart,
  parseDispatchMode,
  planMorningDispatch,
  planWatchdogDispatch,
  planWatchdogOrHold,
  queueSkippingFinishedToday,
  sourcesNeedingWatchdog,
  watchdogChainIsAlive,
} from "./sync-dispatch.ts";

Deno.test("dispatch only advances when the start was explicitly rejected", () => {
  for (const status of [400, 401, 403, 404, 409, 422, 429]) {
    assertEquals(canAdvanceAfterFailedStart(status), true);
  }
  for (const status of [null, 302, 408, 418, 499, 500, 503, 504, 546]) {
    assertEquals(canAdvanceAfterFailedStart(status), false);
  }
});

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

const PROD = "11111111-1111-4111-8111-111111111111";
const PROC = "22222222-2222-4222-8222-222222222222";
const UW = "33333333-3333-4333-8333-333333333333";
const FILE = "44444444-4444-4444-8444-444444444444";
const BRANCH = "55555555-5555-4555-8555-555555555555";
const EMP = "66666666-6666-4666-8666-666666666666";

const sources = [
  { id: FILE, source_key: "file_quality_data" },
  { id: EMP, source_key: "employees" },
  { id: PROD, source_key: "production_data" },
  { id: BRANCH, source_key: "branches" },
  { id: UW, source_key: "underwriting_events" },
  { id: PROC, source_key: "processing_events" },
];

Deno.test("parseDispatchMode treats omitted mode as dispatch", () => {
  assertEquals(parseDispatchMode(undefined), { ok: true, mode: "dispatch" });
  assertEquals(parseDispatchMode({}), { ok: true, mode: "dispatch" });
  assertEquals(parseDispatchMode({ mode: "watchdog" }), { ok: true, mode: "watchdog" });
  assertEquals(parseDispatchMode({ mode: "nope" }).ok, false);
});

Deno.test("morning dispatch starts lights concurrently and only the first heavy", () => {
  const plan = planMorningDispatch(sources);
  assertEquals(plan.concurrent.map((item) => item.source.source_key), [
    "branches",
    "employees",
  ]);
  assertEquals(plan.concurrent.every((item) => item.queue.length === 0), true);
  assertEquals(plan.chained?.source.source_key, "production_data");
  assertEquals(plan.chained?.queue, [PROC, UW, FILE]);
});

Deno.test("watchdog skips running and success on the Denver date", () => {
  const now = new Date("2026-12-04T13:45:00.000Z");
  const remaining = sourcesNeedingWatchdog(
    sources,
    [
      {
        source_config_id: PROD,
        status: "success",
        started_at: "2026-12-04T13:02:00.000Z",
      },
      {
        source_config_id: PROC,
        status: "running",
        started_at: "2026-12-04T13:10:00.000Z",
      },
      {
        source_config_id: UW,
        status: "failed",
        started_at: "2026-12-04T13:05:00.000Z",
      },
      {
        source_config_id: FILE,
        status: "partial",
        started_at: "2026-12-04T13:06:00.000Z",
      },
      {
        source_config_id: BRANCH,
        status: "success",
        started_at: "2026-12-03T13:00:00.000Z",
      },
    ],
    now,
  );
  assertEquals(remaining.map((s) => s.source_key).sort(), [
    "branches",
    "employees",
    "file_quality_data",
    "underwriting_events",
  ]);
});

Deno.test("watchdog plan is a single serialized chain of remaining sources", () => {
  const now = new Date("2026-12-04T13:45:00.000Z");
  const plan = planWatchdogDispatch(
    sources,
    [
      {
        source_config_id: PROD,
        status: "success",
        started_at: "2026-12-04T13:02:00.000Z",
      },
    ],
    now,
  );
  assertEquals(plan.concurrent, []);
  assertEquals(plan.chained?.source.source_key, "processing_events");
  assertEquals(plan.chained?.queue, [UW, BRANCH, EMP, FILE]);
});

Deno.test("initial POST failure advances to the next queued heavy source", () => {
  const plan = planMorningDispatch(sources);
  const byId = new Map(sources.map((source) => [source.id, source]));
  const next = nextAfterFailedStart(plan.chained!, byId);
  assertEquals(next?.source.source_key, "processing_events");
  assertEquals(next?.queue, [UW, FILE]);
});

Deno.test("watchdog holds while any run is still going", () => {
  const now = new Date("2026-12-04T13:45:00.000Z");
  assertEquals(watchdogChainIsAlive([
    {
      source_config_id: PROD,
      status: "running",
      started_at: "2026-12-04T13:15:00.000Z",
    },
  ], now), true);
  assertEquals(watchdogChainIsAlive([
    {
      source_config_id: PROD,
      status: "success",
      started_at: "2026-12-04T13:40:00.000Z",
    },
  ], now), false);
  assertEquals(watchdogChainIsAlive([
    {
      source_config_id: PROD,
      status: "running",
      started_at: "2026-12-04T13:14:59.000Z",
    },
  ], now), false);

  const held = planWatchdogOrHold(sources, [
    {
      source_config_id: PROD,
      status: "running",
      started_at: "2026-12-04T13:20:00.000Z",
    },
  ], now);
  assertEquals(held.hold, true);

  const stale = planWatchdogOrHold(sources, [
    {
      source_config_id: PROD,
      status: "running",
      started_at: "2026-12-04T13:10:00.000Z",
    },
  ], now);
  assertEquals(stale.hold, false);
  if (stale.hold) return;
  assertEquals(stale.plan.chained?.source.source_key, "processing_events");
});

Deno.test("queue skip drops today's running and success ids only", () => {
  const now = new Date("2026-12-04T13:45:00.000Z");
  const queue = queueSkippingFinishedToday(
    [PROD, PROC, UW, FILE, BRANCH],
    [
      {
        source_config_id: PROD,
        status: "success",
        started_at: "2026-12-04T13:02:00.000Z",
      },
      {
        source_config_id: PROC,
        status: "running",
        started_at: "2026-12-04T13:20:00.000Z",
      },
      {
        source_config_id: UW,
        status: "failed",
        started_at: "2026-12-04T13:05:00.000Z",
      },
      {
        source_config_id: FILE,
        status: "partial",
        started_at: "2026-12-04T13:06:00.000Z",
      },
      {
        source_config_id: BRANCH,
        status: "success",
        started_at: "2026-12-04T06:59:59.000Z",
      },
    ],
    now,
  );
  assertEquals(queue, [UW, FILE, BRANCH]);
});

Deno.test("watchdog plan is empty when every source already succeeded", () => {
  const now = new Date("2026-12-04T13:45:00.000Z");
  const plan = planWatchdogDispatch(
    sources,
    sources.map((source) => ({
      source_config_id: source.id,
      status: "success" as const,
      started_at: "2026-12-04T13:05:00.000Z",
    })),
    now,
  );
  assertEquals(plan.chained, null);
  assertEquals(plan.concurrent, []);
});
