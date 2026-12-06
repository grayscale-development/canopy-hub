import { delayBeforeNextHop, dispatchBodyWithTrace, sanitizeTraceHops } from "./trace-budget.ts";
import { postInternalCall } from "./sync-internal-call.ts";
import { retryInternalCall } from "./sync-retry.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(`Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`);
  }
}

Deno.test("untrusted hop histories are bounded, filtered, sorted and skew-clamped", () => {
  const now = 100_000;
  assertEquals(sanitizeTraceHops(null, now), []);
  assertEquals(sanitizeTraceHops("bad", now), []);
  assertEquals(sanitizeTraceHops([105_001, 39_999, 100_000, NaN, Infinity, "1", 40_000, 105_000], now), [40_000, 100_000, 100_000]);
  assertEquals(sanitizeTraceHops(Array(51).fill(now), now), []);
  assertEquals(sanitizeTraceHops(Array(50).fill(now), now).length, 50);
});

Deno.test("trace pacing waits for the oldest relevant hop", () => {
  const now = 100_000;
  const recent = Array.from({ length: 20 }, (_, i) => now - 10_000 + i * 100);
  assertEquals(delayBeforeNextHop(recent.slice(0, 19), now), 0);
  assertEquals(delayBeforeNextHop(recent, now), 50_250);
  assertEquals(delayBeforeNextHop([...recent, now - 60_001], now), 50_250);
  assertEquals(delayBeforeNextHop(Array(20).fill(now + 5_000), now), 60_250);
  assertEquals(delayBeforeNextHop([...recent, now], now), 50_350);
});

Deno.test("dispatch snapshots each light, chained and failed fallback call", () => {
  const hops: number[] = [];
  const bodies = Array.from({ length: 6 }, (_, i) => dispatchBodyWithTrace({ sourceConfigId: `light-${i}` }, hops, 100_000 + i));
  const failedHead = dispatchBodyWithTrace({ sourceConfigId: "head", queue: ["next"] }, hops, 100_006);
  const fallback = dispatchBodyWithTrace({ sourceConfigId: "next" }, hops, 100_007);
  assertEquals(bodies[0].traceHops, [100_000]);
  assertEquals(failedHead.traceHops, Array.from({ length: 7 }, (_, i) => 100_000 + i));
  assertEquals(fallback.traceHops, Array.from({ length: 8 }, (_, i) => 100_000 + i));
  assertEquals(hops.length, 8);
});

class FakeClock {
  time = 1_000_000;
  addedWait = 0;
  now = () => this.time;
  random = () => 0.5;
  sleep = async (ms: number) => { this.time += ms; this.addedWait += ms; };
}

type Model = "fixed" | "bucket";
type Mode = "old" | "retry" | "paced";

class Limiter {
  private start: number | null = null;
  private used = 0;
  private tokens = 30;
  private last = 1_000_000;
  rejected = 0;
  constructor(private clock: FakeClock, private model: Model) {}
  async call() {
    const now = this.clock.now();
    let retryAfterMs = 0;
    if (this.model === "fixed") {
      if (this.start === null || now >= this.start + 60_000) {
        this.start = now;
        this.used = 0;
      }
      if (this.used < 30) this.used += 1;
      else retryAfterMs = this.start + 60_000 - now;
    } else {
      this.tokens = Math.min(30, this.tokens + (now - this.last) / 2_000);
      this.last = now;
      if (this.tokens >= 1) this.tokens -= 1;
      else retryAfterMs = Math.ceil((1 - this.tokens) * 2_000);
    }
    if (retryAfterMs > 0) {
      this.rejected++;
      throw Object.assign(new Error("Rate limit exceeded for trace simulation"), {
        name: "RateLimitError", retryAfterMs,
      });
    }
  }
}

const sources = [
  { name: "production_data", hops: 41, durationMs: 94_000 },
  { name: "processing_events", hops: 18, durationMs: 31_500 },
  { name: "underwriting_events", hops: 42, durationMs: 60_700 },
  { name: "file_quality_data", hops: 10, durationMs: 84_000 },
  { name: "specialist_points_new", hops: 63, durationMs: 467_000 },
  { name: "specialist_points_old", hops: 9, durationMs: 49_000 },
] as const;

async function simulate(model: Model, mode: Mode) {
  const clock = new FakeClock();
  const limiter = new Limiter(clock, model);
  const dispatchHops: number[] = [];
  let received: Record<string, unknown> = {};
  // Six single-chunk lights and the chain start share one dispatch trace.
  for (let i = 0; i < 7; i++) {
    received = dispatchBodyWithTrace({ sourceConfigId: `dispatch-${i}` }, dispatchHops, clock.now());
    await limiter.call();
  }
  let hops = sanitizeTraceHops(received.traceHops, clock.now());
  let completed = 0;
  let failedSource: string | null = null;
  for (const source of sources) {
    for (let i = 0; i < source.hops; i++) {
      // Per-hop timings were not recorded. Model a plausible burst in the
      // first source, then distribute the rest so each source keeps its total.
      const burst = source.name === "production_data" ? 32 : 0;
      const elapsed = (n: number) => n <= burst ? n * 500 :
        burst * 500 + Math.round((n - burst) * (source.durationMs - burst * 500) / (source.hops - burst));
      clock.time += elapsed(i + 1) - elapsed(i);
      try {
        if (mode === "paced") {
          let next: Record<string, unknown> = {};
          await postInternalCall({ sourceConfigId: source.name }, hops, async (body) => {
            await limiter.call();
            next = body;
          }, () => {}, clock);
          hops = sanitizeTraceHops(next.traceHops, clock.now());
        } else if (mode === "retry") {
          await retryInternalCall(() => limiter.call(), clock);
        } else {
          await limiter.call();
        }
        completed++;
      } catch {
        failedSource = source.name;
        return { completed, failedSource, rejected: limiter.rejected, addedWait: clock.addedWait, durationMs: clock.time - 1_000_000 };
      }
    }
  }
  return { completed, failedSource, rejected: limiter.rejected, addedWait: clock.addedWait, durationMs: clock.time - 1_000_000 };
}

Deno.test("real-duration simulation compares trace limiter models", async () => {
  assertEquals(sources.reduce((sum, source) => sum + source.hops, 0), 183);
  for (const model of ["fixed", "bucket"] as const) {
    const old = await simulate(model, "old");
    const retry = await simulate(model, "retry");
    const paced = await simulate(model, "paced");
    assertEquals(old.rejected, 1);
    assertEquals(old.completed, model === "fixed" ? 23 : 30);
    assertEquals(retry.completed, model === "fixed" ? 23 : 183);
    assertEquals(retry.rejected, model === "fixed" ? 1 : 2);
    assertEquals(retry.addedWait, model === "fixed" ? 0 : 2_301);
    assertEquals(paced.completed, 183);
    assertEquals(paced.rejected, 0);
    assertEquals(paced.addedWait, 175_717);
    assertEquals(paced.durationMs, 961_917);
    console.log(`simulation ${model}: ${JSON.stringify({ old, retry, paced, unthrottledDurationMs: 786_200 })}`);
  }
});

Deno.test("an old hop that drops history can exhaust bounded retries", async () => {
  const clock = new FakeClock();
  const limiter = new Limiter(clock, "fixed");
  for (let i = 0; i < 30; i++) await limiter.call();
  const droppedHistory = sanitizeTraceHops(undefined, clock.now());
  let failed = false;
  try {
    await postInternalCall({}, droppedHistory, () => limiter.call(), () => {}, clock);
  } catch { failed = true; }
  assertEquals(failed, true);
  assertEquals(limiter.rejected, 1);
  assertEquals(clock.addedWait, 0);
});
