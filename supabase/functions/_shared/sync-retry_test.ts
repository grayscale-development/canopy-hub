import {
  MAX_SPLIT_DEPTH,
  MIN_SPLIT_SIZE,
  backoffDelayMs,
  classifyError,
  processChunksWithRetry,
  retryInternalCall,
  retryOnceOnTimeout,
} from "./sync-retry.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

function assert(condition: boolean, message: string) {
  if (!condition) throw new Error(message);
}

const timeoutErr = { code: "57014", message: "canceling statement due to statement timeout" };

Deno.test("classifyError retries timeout, 5xx, 429, and network errors", () => {
  assertEquals(classifyError(timeoutErr).transient, true);
  assertEquals(classifyError(timeoutErr).timeout, true);
  assertEquals(
    classifyError(new Error("Unable to upsert: canceling statement due to statement timeout"))
      .timeout,
    true,
  );
  assertEquals(classifyError({ status: 503, message: "bad gateway" }).transient, true);
  assertEquals(classifyError({ status: 429, message: "Too Many Requests" }).transient, true);
  assertEquals(classifyError(new TypeError("fetch failed")).transient, true);
  assertEquals(classifyError({ message: "ECONNRESET" }).transient, true);
});

Deno.test("classifyError does not retry constraint and other 4xx errors", () => {
  assertEquals(classifyError({ code: "23505", message: "duplicate key" }).transient, false);
  assertEquals(classifyError({ code: "23503", message: "foreign key" }).transient, false);
  assertEquals(classifyError({ status: 400, message: "bad request" }).transient, false);
  assertEquals(classifyError({ status: 404, message: "missing" }).transient, false);
  assertEquals(classifyError({ message: "invalid input syntax" }).transient, false);
});

Deno.test("classifyError recognizes trace rate limits and their retry hints", () => {
  const named = Object.assign(new Error("limited"), { name: "RateLimitError", retryAfterMs: 4347 });
  assertEquals(classifyError(named).rateLimited, true);
  assertEquals(classifyError(named).retryAfterMs, 4347);
  assertEquals(classifyError(named).transient, true);
  const message = new Error("Rate limit exceeded for trace abc. Retry after 1901ms.");
  assertEquals(classifyError(message).retryAfterMs, 1901);
  assertEquals(classifyError(message).transient, true);
  assertEquals(classifyError("Rate limit exceeded for trace abc").rateLimited, true);
  assertEquals(classifyError("Retry after 42 ms").rateLimited, true);
  assertEquals(classifyError({ name: "RateLimitError", retryAfterMs: Infinity, message: "Retry after 42ms" }).retryAfterMs, 42);
  assertEquals(classifyError({ status: 400, message: "Retry after 42ms" }).transient, false);
  assertEquals(classifyError({ status: 404, message: "Rate limit exceeded for trace abc" }).transient, false);
});

Deno.test("classifyError recognizes a runtime RateLimitError instance", () => {
  class FakeRateLimitError extends Error {}
  const errors = Deno.errors as unknown as Record<string, unknown>;
  const original = Object.getOwnPropertyDescriptor(errors, "RateLimitError");
  try {
    Object.defineProperty(errors, "RateLimitError", { value: FakeRateLimitError, configurable: true });
    const error = new FakeRateLimitError("limited");
    error.name = "AnotherName";
    assertEquals(classifyError(error).rateLimited, true);
  } finally {
    if (original) Object.defineProperty(errors, "RateLimitError", original);
    else delete errors.RateLimitError;
  }
});

Deno.test("retryInternalCall waits for trace rate-limit hints", async () => {
  const sleeps: number[] = [];
  const retries: unknown[] = [];
  const clock = { sleep: async (ms: number) => { sleeps.push(ms); }, random: () => 0.5 };
  let calls = 0;
  const result = await retryInternalCall(async () => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error("limited"), { name: "RateLimitError", retryAfterMs: 1901 });
    return "ok";
  }, clock, (details) => retries.push(details));
  assertEquals(result, "ok");
  assertEquals(sleeps, [2201]);
  assertEquals(retries, [{ attempt: 1, delayMs: 2201, retryAfterMs: 1901 }]);
});

Deno.test("retryInternalCall accepts trace limit names, instances and messages", async () => {
  class RuntimeRateLimitError extends Error {}
  const errors = Deno.errors as unknown as Record<string, unknown>;
  const original = Object.getOwnPropertyDescriptor(errors, "RateLimitError");
  try {
    Object.defineProperty(errors, "RateLimitError", { value: RuntimeRateLimitError, configurable: true });
    for (const error of [
      { name: "RateLimitError" },
      new RuntimeRateLimitError("limited"),
      new Error("Rate limit exceeded for trace abc"),
      new Error("Retry after 42ms"),
      { status: 429 },
    ]) {
      let calls = 0;
      await retryInternalCall(async () => { if (++calls === 1) throw error; }, {
        sleep: async () => {}, random: () => 0.5,
      });
      assertEquals(calls, 2);
    }
  } finally {
    if (original) Object.defineProperty(errors, "RateLimitError", original);
    else delete errors.RateLimitError;
  }
});

Deno.test("retryInternalCall stops on non-transient errors, sleep cap and exhaustion", async () => {
  const sleeps: number[] = [];
  const clock = { sleep: async (ms: number) => { sleeps.push(ms); }, random: () => 0.5 };
  for (const error of [
    { status: 404, message: "missing" },
    { name: "RateLimitError", retryAfterMs: 20_000 },
  ]) {
    let thrown: unknown;
    try { await retryInternalCall(async () => { throw error; }, clock); } catch (err) { thrown = err; }
    assert(thrown === error, "must throw the original error");
    assertEquals(sleeps, []);
  }
  const error = { status: 429, message: "limited" };
  let calls = 0;
  let thrown: unknown;
  try { await retryInternalCall(async () => { calls += 1; throw error; }, clock); } catch (err) { thrown = err; }
  assert(thrown === error, "must throw the final error on exhaustion");
  assertEquals(calls, 4);
  assertEquals(sleeps, [1000, 3000, 7000]);
});

Deno.test("the original 4xx status set still governs chunk retries", async () => {
  for (const status of [400, 401, 403, 404, 409, 422]) {
    assertEquals(classifyError({ status, message: "fetch failed" }).transient, false);
  }
  assertEquals(classifyError({ status: 408, message: "fetch failed" }).transient, true);
  assertEquals(classifyError({ status: 418, code: "57014", message: "statement timeout" }).transient, true);
  let calls = 0;
  await processChunksWithRetry([1], 1, async () => {
    if (++calls === 1) throw { status: 408, message: "fetch failed" };
  }, { sleep: async () => {}, random: () => 0.5 });
  assertEquals(calls, 2);
});

Deno.test("retryInternalCall applies the sleep cap across retries", async () => {
  const sleeps: number[] = [];
  const errors = [
    { name: "RateLimitError", retryAfterMs: 15_000 },
    { name: "RateLimitError", retryAfterMs: 5_000 },
  ];
  let calls = 0;
  let thrown: unknown;
  try {
    await retryInternalCall(async () => { throw errors[calls++]; }, {
      sleep: async (ms) => { sleeps.push(ms); }, random: () => 0.5,
    });
  } catch (err) { thrown = err; }
  assert(thrown === errors[1], "must throw the error that exceeds the remaining cap");
  assertEquals(sleeps, [15_300]);
});

Deno.test("backoff uses 1s, 3s, 7s with injectable jitter", () => {
  const random = () => 0.5;
  assertEquals(backoffDelayMs(0, random), 1000);
  assertEquals(backoffDelayMs(1, random), 3000);
  assertEquals(backoffDelayMs(2, random), 7000);
});

Deno.test("processChunksWithRetry retries transient errors with injectable sleep", async () => {
  const sleeps: number[] = [];
  let calls = 0;
  await processChunksWithRetry(
    [1, 2, 3],
    3,
    async () => {
      calls += 1;
      if (calls < 3) throw { status: 503, message: "unavailable" };
    },
    {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    },
  );
  assertEquals(calls, 3);
  assertEquals(sleeps, [1000, 3000]);
});

Deno.test("processChunksWithRetry does not retry non-transient errors", async () => {
  let calls = 0;
  let thrown: unknown = null;
  try {
    await processChunksWithRetry(
      [1, 2],
      2,
      async () => {
        calls += 1;
        throw { code: "23505", message: "duplicate key value violates unique constraint" };
      },
      { sleep: async () => {}, random: () => 0.5 },
    );
  } catch (err) {
    thrown = err;
  }
  assertEquals(calls, 1);
  assert(thrown != null, "expected the constraint error to propagate");
  assertEquals(classifyError(thrown).transient, false);
});

Deno.test("second statement timeout splits the chunk", async () => {
  const seen: number[][] = [];
  const sleeps: number[] = [];
  await processChunksWithRetry(
    Array.from({ length: 20 }, (_, i) => i),
    20,
    async (chunk) => {
      seen.push([...chunk]);
      if (chunk.length > 10) {
        throw timeoutErr;
      }
    },
    {
      sleep: async (ms) => {
        sleeps.push(ms);
      },
      random: () => 0.5,
    },
  );
  assertEquals(seen[0]?.length, 20);
  assertEquals(seen[1]?.length, 20);
  assert(seen.some((chunk) => chunk.length === 10), "expected halves of 10");
  assertEquals(sleeps[0], 1000);
});

Deno.test("chunks at min size are not split after the second timeout", async () => {
  let calls = 0;
  let thrown = false;
  try {
    await processChunksWithRetry(
      Array.from({ length: MIN_SPLIT_SIZE }, (_, i) => i),
      MIN_SPLIT_SIZE,
      async () => {
        calls += 1;
        throw timeoutErr;
      },
      { sleep: async () => {}, random: () => 0.5 },
    );
  } catch {
    thrown = true;
  }
  assertEquals(thrown, true);
  assertEquals(calls, 2);
});

Deno.test("429 retries without splitting", async () => {
  const seen: number[] = [];
  let thrown = false;
  try {
    await processChunksWithRetry(
      Array.from({ length: 20 }, (_, i) => i),
      20,
      async (chunk) => {
        seen.push(chunk.length);
        throw { status: 429, message: "Too Many Requests" };
      },
      { sleep: async () => {}, random: () => 0.5 },
    );
  } catch {
    thrown = true;
  }
  assertEquals(thrown, true);
  assertEquals(seen, [20, 20, 20, 20]);
});

Deno.test("split depth stops at MAX_SPLIT_DEPTH", async () => {
  assertEquals(MAX_SPLIT_DEPTH, 2);
  let calls = 0;
  let thrown = false;
  try {
    await processChunksWithRetry(
      Array.from({ length: 40 }, (_, i) => i),
      40,
      async () => {
        calls += 1;
        throw timeoutErr;
      },
      { sleep: async () => {}, random: () => 0.5 },
    );
  } catch {
    thrown = true;
  }
  assertEquals(thrown, true);
  assert(calls > 2, "expected splits before failing");
});

Deno.test("retryOnceOnTimeout retries a timeout result once", async () => {
  const sleeps: number[] = [];
  let calls = 0;
  const result = await retryOnceOnTimeout(
    async () => {
      calls += 1;
      if (calls === 1) return { error: timeoutErr };
      return { error: null, data: "ok" };
    },
    (value) => Boolean(value.error && classifyError(value.error).timeout),
    { sleep: async (ms) => { sleeps.push(ms); } },
  );
  assertEquals(calls, 2);
  assertEquals(sleeps, [2000]);
  assertEquals(result, { error: null, data: "ok" });
});

Deno.test("retryOnceOnTimeout does not retry non-timeout errors", async () => {
  let calls = 0;
  const result = await retryOnceOnTimeout(
    async () => {
      calls += 1;
      return { error: { code: "23505", message: "duplicate key" } };
    },
    (value) => Boolean(value.error && classifyError(value.error).timeout),
    { sleep: async () => { throw new Error("should not sleep"); } },
  );
  assertEquals(calls, 1);
  assertEquals(result.error?.code, "23505");
});
