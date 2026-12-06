import { createQueueHandoff, finishFailedContinuation } from "./sync-handoff.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

const NEXT = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const REST = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

function setup() {
  const posts: Array<{ id: string; queue: string[] }> = [];
  const logs: Array<{ level: string; message: string }> = [];
  const handoff = createQueueHandoff({
    postNext: async (id, queue) => {
      posts.push({ id, queue });
    },
    log: (level, message) => {
      logs.push({ level, message });
    },
  });
  return { posts, logs, handoff };
}

const queue = [NEXT, REST];

Deno.test("handoff on success posts the next source exactly once", async () => {
  const { posts, logs, handoff } = setup();
  await handoff.handoffIfTerminal({
    status: "success",
    queue,
    runId: "run-success",
    fromSourceKey: "production_data",
    reason: "success",
  });
  await handoff.handoffIfTerminal({
    status: "success",
    queue,
    runId: "run-success",
    fromSourceKey: "production_data",
    reason: "success",
  });
  assertEquals(posts, [{ id: NEXT, queue: [REST] }]);
  assertEquals(logs[0]?.message, "data-sync queued next source");
  assertEquals(handoff.didHandoff, true);
});

Deno.test("handoff on failed run posts the next source exactly once", async () => {
  const { posts, handoff } = setup();
  await handoff.handoffIfTerminal({
    status: "failed",
    queue,
    runId: "run-failed",
    fromSourceKey: "underwriting_events",
    reason: "partial",
  });
  assertEquals(posts.length, 1);
  assertEquals(posts[0]?.id, NEXT);
});

Deno.test("continueRun failure hands off exactly once", async () => {
  const { posts, logs, handoff } = setup();
  await handoff.handoffIfTerminal({
    status: "failed",
    queue,
    runId: "run-cont",
    fromSourceKey: "processing_events",
    reason: "continue_run_failed",
  });
  await handoff.handoffIfTerminal({
    status: "failed",
    queue,
    runId: "run-cont",
    fromSourceKey: "processing_events",
    reason: "outer_catch",
  });
  assertEquals(posts.length, 1);
  assertEquals(logs[0]?.message, "data-sync queued next source");
});

Deno.test("continueRun failure attempts both persistence and alert before one handoff", async () => {
  for (const failing of ["none", "persist", "alert", "both"]) {
    const steps: string[] = [];
    const { posts, handoff } = setup();
    await finishFailedContinuation({
      persist: async () => { steps.push("persist"); if (failing === "persist" || failing === "both") throw new Error("persist"); },
      alert: async () => { steps.push("alert"); if (failing === "alert" || failing === "both") throw new Error("alert"); },
      onError: (step) => steps.push(`error:${step}`),
      handoff: async () => {
        steps.push("handoff");
        await handoff.handoffIfTerminal({ status: "failed", queue, runId: "run", fromSourceKey: "source", reason: "continue_run_failed" });
        await handoff.handoffIfTerminal({ status: "failed", queue, runId: "run", fromSourceKey: "source", reason: "outer_catch" });
      },
    });
    assertEquals(posts.length, 1);
    assertEquals(steps.filter((step) => !step.startsWith("error:")), ["persist", "alert", "handoff"]);
    assertEquals(steps.filter((step) => step.startsWith("error:")).length, failing === "both" ? 2 : failing === "none" ? 0 : 1);
  }
});

Deno.test("outer catch hands off exactly once", async () => {
  const { posts, handoff } = setup();
  await handoff.handoffIfTerminal({
    status: "failed",
    queue,
    runId: "run-outer",
    fromSourceKey: "specialist_points_old",
    reason: "outer_catch",
  });
  assertEquals(posts.length, 1);
});

Deno.test("empty queue and running status do not hand off", async () => {
  const { posts, handoff } = setup();
  await handoff.handoffIfTerminal({
    status: "success",
    queue: [],
    runId: "run-manual",
    fromSourceKey: "production_data",
    reason: "success",
  });
  await handoff.handoffIfTerminal({
    status: "running",
    queue,
    runId: "run-cont",
    fromSourceKey: "production_data",
    reason: "success",
  });
  assertEquals(posts, []);
  assertEquals(handoff.didHandoff, false);
});

Deno.test("handoff skips sources that already ran today and posts the next", async () => {
  const posts: Array<{ id: string; queue: string[] }> = [];
  const THIRD = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
  const now = new Date("2026-12-04T13:45:00.000Z");
  const handoff = createQueueHandoff({
    postNext: async (id, queue) => {
      posts.push({ id, queue });
    },
    log: () => {},
    now: () => now,
    runsToday: async () => [
      {
        source_config_id: NEXT,
        status: "success",
        started_at: "2026-12-04T07:00:00.000Z",
      },
      {
        source_config_id: REST,
        status: "running",
        started_at: "2026-12-04T13:20:00.000Z",
      },
      {
        source_config_id: THIRD,
        status: "failed",
        started_at: "2026-12-04T13:05:00.000Z",
      },
    ],
  });
  await handoff.handoffIfTerminal({
    status: "success",
    queue: [NEXT, REST, THIRD],
    runId: "run-skip",
    fromSourceKey: "production_data",
    reason: "success",
  });
  assertEquals(posts, [{ id: THIRD, queue: [] }]);
  assertEquals(handoff.didHandoff, true);
});

Deno.test("handoff does not post when every queued source already finished today", async () => {
  const posts: Array<{ id: string; queue: string[] }> = [];
  const logs: Array<{ level: string; message: string }> = [];
  const now = new Date("2026-12-04T13:45:00.000Z");
  const handoff = createQueueHandoff({
    postNext: async (id, queue) => {
      posts.push({ id, queue });
    },
    log: (level, message) => {
      logs.push({ level, message });
    },
    now: () => now,
    runsToday: async () => [
      {
        source_config_id: NEXT,
        status: "success",
        started_at: "2026-12-04T13:02:00.000Z",
      },
      {
        source_config_id: REST,
        status: "running",
        started_at: "2026-12-04T13:30:00.000Z",
      },
    ],
  });
  await handoff.handoffIfTerminal({
    status: "partial",
    queue,
    runId: "run-all-done",
    fromSourceKey: "processing_events",
    reason: "partial",
  });
  assertEquals(posts, []);
  assertEquals(logs[0]?.level, "info");
  assertEquals(logs[0]?.message, "data-sync queue hand-off skipped finished sources");
  assertEquals(handoff.didHandoff, true);
});

Deno.test("handoff still posts a source whose only today run failed", async () => {
  const posts: Array<{ id: string; queue: string[] }> = [];
  const now = new Date("2026-12-04T13:45:00.000Z");
  const handoff = createQueueHandoff({
    postNext: async (id, queue) => {
      posts.push({ id, queue });
    },
    log: () => {},
    now: () => now,
    runsToday: async () => [
      {
        source_config_id: NEXT,
        status: "failed",
        started_at: "2026-12-04T13:02:00.000Z",
      },
      {
        source_config_id: NEXT,
        status: "success",
        started_at: "2026-12-04T06:30:00.000Z",
      },
    ],
  });
  await handoff.handoffIfTerminal({
    status: "failed",
    queue,
    runId: "run-retry",
    fromSourceKey: "underwriting_events",
    reason: "outer_catch",
  });
  assertEquals(posts, [{ id: NEXT, queue: [REST] }]);
});

Deno.test("handoff lookup errors are logged and do not throw", async () => {
  const logs: Array<{ level: string; message: string }> = [];
  const handoff = createQueueHandoff({
    postNext: async () => {
      throw new Error("should not post");
    },
    log: (level, message) => {
      logs.push({ level, message });
    },
    runsToday: async () => {
      throw new Error("sync_runs unavailable");
    },
  });
  await handoff.handoffIfTerminal({
    status: "success",
    queue,
    runId: "run-lookup",
    fromSourceKey: "production_data",
    reason: "success",
  });
  assertEquals(logs[0]?.level, "error");
  assertEquals(logs[0]?.message, "data-sync queue hand-off failed");
});

Deno.test("hand-off errors are logged and do not throw", async () => {
  const logs: Array<{ level: string; message: string }> = [];
  const handoff = createQueueHandoff({
    postNext: async () => {
      throw new Error("boom");
    },
    log: (level, message) => {
      logs.push({ level, message });
    },
  });
  await handoff.handoffIfTerminal({
    status: "failed",
    queue,
    runId: "run-err",
    fromSourceKey: "file_quality_data",
    reason: "outer_catch",
  });
  assertEquals(logs[0]?.level, "error");
  assertEquals(logs[0]?.message, "data-sync queue hand-off failed");
});
