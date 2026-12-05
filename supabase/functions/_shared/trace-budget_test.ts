import { delayBeforeNextHop, sanitizeTraceHops } from "./trace-budget.ts";
import { postInternalCall } from "./sync-internal-call.ts";
import { retryInternalCall } from "./sync-retry.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

Deno.test("trace hop history is filtered, sorted and bounded", () => {
  const now = 100_000;
  assertEquals(sanitizeTraceHops(null, now), []);
  assertEquals(sanitizeTraceHops("bad", now), []);
  assertEquals(sanitizeTraceHops([105_001, 39_999, 100_000, NaN, "1", 40_000, 105_000], now), [40_000, 100_000, 105_000]);
  assertEquals(sanitizeTraceHops(Array.from({ length: 60 }, (_, i) => now - i), now), Array.from({ length: 50 }, (_, i) => now - 49 + i));
});

Deno.test("trace pacing waits for the oldest relevant hop", () => {
  const now = 100_000;
  const recent = Array.from({ length: 20 }, (_, i) => now - 10_000 + i * 100);
  assertEquals(delayBeforeNextHop(recent.slice(0, 19), now), 0);
  assertEquals(delayBeforeNextHop(recent, now), 50_250);
  assertEquals(delayBeforeNextHop([...recent, now - 60_001], now), 50_250);
  assertEquals(delayBeforeNextHop([now - 60_001, ...recent.slice(0, 19)], now), 0);
  assertEquals(delayBeforeNextHop(Array(20).fill(now + 5_000), now), 60_250);
  assertEquals(delayBeforeNextHop([...recent, now], now), 50_350);
});

class FakeClock {
  time = 1_000_000;
  addedWait = 0;
  now = () => this.time;
  random = () => 0.5;
  sleep = async (ms: number) => { this.time += ms; this.addedWait += ms; };
}

class FixedWindowLimiter {
  private start: number | null = null;
  private used = 0;
  rejected = 0;
  constructor(private clock: FakeClock) {}
  async call() {
    const now = this.clock.now();
    if (this.start === null || now >= this.start + 60_000) {
      this.start = now;
      this.used = 0;
    }
    if (this.used >= 30) {
      this.rejected += 1;
      throw Object.assign(new Error("Rate limit exceeded for trace fake"), {
        name: "RateLimitError",
        retryAfterMs: this.start + 60_000 - now,
      });
    }
    this.used += 1;
  }
}

async function simulate(mode: "old" | "paced" | "retry", workMs: number) {
  const clock = new FakeClock();
  const limiter = new FixedWindowLimiter(clock);
  let hops: number[] = [];
  let completed = 0;
  let failedHop: number | null = null;
  for (let hop = 1; hop <= 90; hop += 1) {
    try {
      if (mode === "paced") {
        const received: Record<string, unknown>[] = [];
        await postInternalCall({ sourceConfigId: `source-${Math.floor((hop - 1) / 15)}` }, hops, async (body) => {
          await limiter.call();
          received.push(body);
        }, () => {}, clock);
        // Model the next invocation receiving the body, including source handoffs.
        hops = sanitizeTraceHops(received[0]?.traceHops, clock.now());
      } else if (mode === "retry") {
        await retryInternalCall(() => limiter.call(), clock);
      } else {
        await limiter.call();
      }
      completed += 1;
      clock.time += workMs;
    } catch {
      failedHop = hop;
      break;
    }
  }
  return { completed, failedHop, rejected: limiter.rejected, addedWait: clock.addedWait };
}

Deno.test("90-hop fixed-window simulation compares old, paced and retry-only chains", async () => {
  const old = await simulate("old", 500);
  const paced = await simulate("paced", 500);
  const retryHot = await simulate("retry", 500);
  // Retry-only can finish when its rate-limit hints fit inside the 20s cap.
  const retry = await simulate("retry", 1550);
  assertEquals(old.completed, 30);
  assertEquals(old.failedHop, 31);
  assertEquals(paced.completed, 90);
  assertEquals(paced.rejected, 0);
  assertEquals(retryHot.failedHop, 31);
  assertEquals(retryHot.addedWait, 0);
  assertEquals(retry.completed, 90);
  assertEquals(retry.rejected, 2);
  console.log(`simulation: old failed hop ${old.failedHop}; paced ${paced.completed} hops, ${paced.addedWait}ms wait, ${paced.rejected} rejections; retry-only ${retry.completed} hops, ${retry.addedWait}ms wait, ${retry.rejected} rejections`);
});
