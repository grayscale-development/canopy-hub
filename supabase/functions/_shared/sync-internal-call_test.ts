import { ensureInternalResponseOk, postInternalCall } from "./sync-internal-call.ts";
import { createQueueHandoff } from "./sync-handoff.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

Deno.test("internal HTTP responses preserve status for retry decisions", async () => {
  for (const status of [400, 401, 403, 404, 409, 422, 429, 500, 503]) {
    let calls = 0;
    const sleeps: number[] = [];
    const hops: number[] = [];
    try {
      await postInternalCall({}, hops, async () => {
        calls += 1;
        await ensureInternalResponseOk(new Response('{"error":"fetch failed, 429"}', { status }), "sync");
      }, () => {}, { now: () => 100_000, sleep: async (ms) => { sleeps.push(ms); }, random: () => 0.5 });
    } catch { /* expected */ }
    const retryable = status === 429;
    assertEquals(calls, retryable ? 4 : 1);
    assertEquals(sleeps, retryable ? [1000, 3000, 7000] : []);
    assertEquals(hops.length, calls);
  }
});

Deno.test("ambiguous 5xx and network errors do not retry even with rate-like text", async () => {
  for (const error of [
    { status: 504, message: "Retry after 500ms" },
    { status: 546, message: "429" },
    new TypeError("fetch failed: Retry after 500ms"),
    new Error("connection reset"),
    { status: 418, message: "Retry after 500ms" },
  ]) {
    let calls = 0;
    let thrown: unknown;
    try {
      await postInternalCall({}, [], async () => { calls++; throw error; }, () => {}, {
        sleep: async () => { throw new Error("unexpected retry sleep"); },
      });
    } catch (err) { thrown = err; }
    assertEquals(calls, 1);
    if (thrown !== error) throw new Error("Expected the original failure");
  }
});

Deno.test("handoff sends the current trace history after a failed continuation", async () => {
  let time = 100_000;
  const clock = { now: () => time, sleep: async (ms: number) => { time += ms; }, random: () => 0.5 };
  const hops = [99_000];
  try {
    await postInternalCall({ runId: "run" }, hops, async () => { throw { status: 400 }; }, () => {}, clock);
  } catch { /* a failed call must still be counted */ }
  let body: Record<string, unknown> | undefined;
  const handoff = createQueueHandoff({
    postNext: (sourceConfigId, queue) => postInternalCall({ sourceConfigId, startAt: 0, queue }, hops, async (next) => { body = next; }, () => {}, clock),
    log: () => {},
  });
  time += 500;
  await handoff.handoffIfTerminal({ status: "failed", queue: ["next", "rest"], runId: "run", fromSourceKey: "source", reason: "continue_run_failed" });
  assertEquals(body, { sourceConfigId: "next", startAt: 0, queue: ["rest"], traceHops: [99_000, 100_000, 100_500] });
});

Deno.test("each retry gets its own timestamp and the updated body", async () => {
  let time = 100_000;
  const bodies: Record<string, unknown>[] = [];
  const warnings: Record<string, unknown>[] = [];
  const hops = [99_000];
  await postInternalCall({ runId: "run" }, hops, async (body) => {
    bodies.push(body);
    if (bodies.length === 1) throw { name: "RateLimitError", retryAfterMs: 1_000 };
  }, (level, _message, details) => { if (level === "warn") warnings.push(details ?? {}); }, {
    now: () => time, sleep: async (ms) => { time += ms; }, random: () => 0.5,
  });
  assertEquals(bodies.map((body) => body.traceHops), [[99_000, 100_000], [99_000, 100_000, 101_300]]);
  assertEquals(warnings, [{ attempt: 1, delayMs: 1300, retryAfterMs: 1000 }]);
});

Deno.test("internal call paces and prunes the outgoing trace history", async () => {
  let time = 100_000;
  const hops = Array(20).fill(99_000);
  const sleeps: number[] = [];
  const infos: Record<string, unknown>[] = [];
  let body: Record<string, unknown> | undefined;
  await postInternalCall({}, hops, async (next) => { body = next; }, (level, _message, details) => {
    if (level === "info") infos.push(details ?? {});
  }, {
    now: () => time, sleep: async (ms) => { sleeps.push(ms); time += ms; },
  });
  assertEquals(sleeps, [59_250]);
  assertEquals(infos, [{ delayMs: 59_250 }]);
  assertEquals(body, { traceHops: [159_250] });
  assertEquals(hops, [159_250]);
});

Deno.test("pacing sleep is bounded across retries", async () => {
  let time = 100_000;
  const hops = Array(20).fill(time);
  const sleeps: number[] = [];
  let calls = 0;
  let thrown: unknown;
  try {
    await postInternalCall({}, hops, async () => {
      calls++;
      // Simulate concurrent mutation: a second long pause must stop, not
      // silently send early or exceed this invocation's pacing budget.
      hops.splice(0, hops.length, ...Array(20).fill(time));
      throw { name: "RateLimitError" };
    }, () => {}, {
      now: () => time, random: () => 0.5,
      sleep: async (ms) => { sleeps.push(ms); time += ms; },
    });
  } catch (err) { thrown = err; }
  assertEquals(calls, 1);
  assertEquals(sleeps, [60_250, 1_000]);
  assertEquals((thrown as Error).message, "Trace pacing sleep budget exceeded");
});
