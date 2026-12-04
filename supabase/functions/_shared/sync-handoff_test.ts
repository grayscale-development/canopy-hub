import { createQueueHandoff } from "./sync-handoff.ts";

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
