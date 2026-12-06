export type SleepFn = (ms: number) => Promise<void>;
export type RandomFn = () => number;

export const RETRY_BACKOFF_MS = [1000, 3000, 7000] as const;
export const MIN_SPLIT_SIZE = 10;
export const MAX_SPLIT_DEPTH = 2;
export const MAX_TIMEOUT_ATTEMPTS_PER_CHUNK = 6;
export const MAX_EXTRA_SLEEP_MS = 20_000;
export const SNAPSHOT_TIMEOUT_RETRY_MS = 2000;

export interface RetryClock {
  sleep: SleepFn;
  random: RandomFn;
}

export interface ClassifiedError {
  transient: boolean;
  timeout: boolean;
  rateLimited: boolean;
  retryAfterMs: number | null;
  status: number | null;
  code: string | null;
  message: string;
}

const TIMEOUT_MESSAGE_RE = /statement timeout/i;
const NETWORK_MESSAGE_RE =
  /fetch failed|failed to fetch|network|econnreset|econnrefused|enotfound|etimedout|und_err|connection reset|socket hang up/i;
const CONSTRAINT_CODE_RE = /^23\d{3}$/;

const NON_RETRYABLE_STATUSES = new Set([400, 401, 403, 404, 409, 422]);

function asRecord(err: unknown): Record<string, unknown> | null {
  if (!err || typeof err !== "object") return null;
  return err as Record<string, unknown>;
}

function readString(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value : null;
}

function readNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function collectErrorParts(err: unknown): {
  message: string;
  code: string | null;
  status: number | null;
} {
  const messages: string[] = [];
  let code: string | null = null;
  let status: number | null = null;
  const seen = new Set<unknown>();

  const visit = (value: unknown, depth: number) => {
    if (value == null || depth > 4 || seen.has(value)) return;
    if (typeof value === "string") {
      messages.push(value);
      return;
    }
    if (typeof value !== "object") return;
    seen.add(value);
    const rec = value as Record<string, unknown>;
    const nextCode = readString(rec.code) ?? readString(rec.errcode);
    if (nextCode && !code) code = nextCode;
    const nextStatus = readNumber(rec.status) ?? readNumber(rec.statusCode);
    if (nextStatus != null && status == null) status = nextStatus;
    if (typeof rec.message === "string") messages.push(rec.message);
    if ("cause" in rec) visit(rec.cause, depth + 1);
    if ("error" in rec) visit(rec.error, depth + 1);
  };

  if (typeof err === "string") messages.push(err);
  else visit(err, 0);

  return {
    message: messages.join(" | "),
    code,
    status,
  };
}

export function classifyError(err: unknown): ClassifiedError {
  const parts = collectErrorParts(err);
  const rec = asRecord(err);
  const name = rec && typeof rec.name === "string" ? rec.name : "";
  const code = parts.code;
  const status = parts.status;
  const message = parts.message;
  const rateLimitError = (Deno.errors as unknown as { RateLimitError?: typeof Error })
    .RateLimitError;
  const hint = /retry after (\d+)\s*ms/i.exec(message);
  const retryAfterMs = readNumber(rec?.retryAfterMs) ??
    (hint ? readNumber(Number(hint[1])) : null);

  const timeout = code === "57014" || TIMEOUT_MESSAGE_RE.test(message);
  const http429 = status === 429 || code === "429" || /\b429\b/.test(message) ||
    /too many requests/i.test(message);
  const rateLimited = http429 || name === "RateLimitError" ||
    (typeof rateLimitError === "function" && err instanceof rateLimitError) ||
    /rate limit exceeded for trace/i.test(message) || hint !== null;
  const http5xx = (status != null && status >= 500 && status <= 599) ||
    (code != null && /^5\d\d$/.test(code));
  const network = name === "TypeError" || NETWORK_MESSAGE_RE.test(message);

  if (status != null && NON_RETRYABLE_STATUSES.has(status)) {
    return { transient: false, timeout: false, rateLimited: false, retryAfterMs, status, code, message };
  }
  if (code && CONSTRAINT_CODE_RE.test(code)) {
    return { transient: false, timeout: false, rateLimited: false, retryAfterMs, status, code, message };
  }

  const transient = timeout || rateLimited || http5xx || network;
  return { transient, timeout, rateLimited, retryAfterMs, status, code, message };
}

export function isStatementTimeout(err: unknown): boolean {
  return classifyError(err).timeout;
}

export function backoffDelayMs(attemptIndex: number, random: RandomFn): number {
  const base = RETRY_BACKOFF_MS[Math.min(attemptIndex, RETRY_BACKOFF_MS.length - 1)];
  const jitter = 0.8 + random() * 0.4;
  return Math.round(base * jitter);
}

const defaultClock: RetryClock = {
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  random: () => Math.random(),
};

function isInternalRateLimit(err: unknown, classified: ClassifiedError): boolean {
  // An HTTP response has already reached the callee or a gateway. Only a 429
  // is safe to retry; an error body must not turn a 5xx into a rate limit.
  if (classified.status !== null) return classified.status === 429;
  if (classified.code && /^[45]\d\d$/.test(classified.code)) {
    return classified.code === "429";
  }
  const rec = asRecord(err);
  const name = typeof rec?.name === "string" ? rec.name : "";
  const rateLimitError = (Deno.errors as unknown as { RateLimitError?: typeof Error }).RateLimitError;
  if (name === "RateLimitError" || (typeof rateLimitError === "function" && err instanceof rateLimitError)) return true;
  if (name === "TypeError" || name === "TimeoutError" || NETWORK_MESSAGE_RE.test(classified.message) || TIMEOUT_MESSAGE_RE.test(classified.message)) return false;
  return /rate limit exceeded for trace/i.test(classified.message) || /retry after (\d+)\s*ms/i.test(classified.message);
}

export async function retryInternalCall<T>(
  op: () => Promise<T>,
  clock: Partial<RetryClock> = {},
  onRetry: (details: { attempt: number; delayMs: number; retryAfterMs: number | null }) => void = () => {},
): Promise<T> {
  const sleep = clock.sleep ?? defaultClock.sleep;
  const random = clock.random ?? defaultClock.random;
  let sleptMs = 0;
  for (let attempt = 0;; attempt += 1) {
    try {
      return await op();
    } catch (err) {
      const classified = classifyError(err);
      if (!isInternalRateLimit(err, classified) || attempt >= RETRY_BACKOFF_MS.length) throw err;
      const delayMs = classified.retryAfterMs !== null
        ? Math.max(0, classified.retryAfterMs) + 250 + Math.floor(random() * 100)
        : backoffDelayMs(attempt, random);
      if (sleptMs + delayMs > MAX_EXTRA_SLEEP_MS) throw err;
      onRetry({ attempt: attempt + 1, delayMs, retryAfterMs: classified.retryAfterMs });
      await sleep(delayMs);
      sleptMs += delayMs;
    }
  }
}

interface ChunkAttemptState {
  timeoutAttempts: number;
  sleptMs: number;
  splitDepth: number;
}

export async function processChunksWithRetry<T>(
  items: T[],
  chunkSize: number,
  worker: (chunk: T[]) => Promise<void>,
  clock: Partial<RetryClock> = {},
): Promise<void> {
  if (!items.length) return;
  const size = chunkSize > 0 ? chunkSize : items.length;
  const resolved: RetryClock = {
    sleep: clock.sleep ?? defaultClock.sleep,
    random: clock.random ?? defaultClock.random,
  };
  for (let i = 0; i < items.length; i += size) {
    await processPiece(items.slice(i, i + size), worker, resolved, {
      timeoutAttempts: 0,
      sleptMs: 0,
      splitDepth: 0,
    });
  }
}

async function processPiece<T>(
  chunk: T[],
  worker: (chunk: T[]) => Promise<void>,
  clock: RetryClock,
  state: ChunkAttemptState,
): Promise<void> {
  if (!chunk.length) return;
  let timeoutsOnPiece = 0;
  let retryIndex = 0;

  while (true) {
    try {
      await worker(chunk);
      return;
    } catch (err) {
      const classified = classifyError(err);
      if (!classified.transient) throw err;

      if (classified.timeout) {
        timeoutsOnPiece += 1;
        state.timeoutAttempts += 1;
        const canSplit = timeoutsOnPiece >= 2 &&
          chunk.length > MIN_SPLIT_SIZE &&
          state.splitDepth < MAX_SPLIT_DEPTH &&
          state.timeoutAttempts <= MAX_TIMEOUT_ATTEMPTS_PER_CHUNK;
        if (canSplit) {
          const mid = Math.ceil(chunk.length / 2);
          const nextState = {
            timeoutAttempts: state.timeoutAttempts,
            sleptMs: state.sleptMs,
            splitDepth: state.splitDepth + 1,
          };
          await processPiece(chunk.slice(0, mid), worker, clock, nextState);
          await processPiece(chunk.slice(mid), worker, clock, nextState);
          state.timeoutAttempts = nextState.timeoutAttempts;
          state.sleptMs = nextState.sleptMs;
          return;
        }
        if (
          timeoutsOnPiece >= 2 &&
          (chunk.length <= MIN_SPLIT_SIZE ||
            state.splitDepth >= MAX_SPLIT_DEPTH ||
            state.timeoutAttempts > MAX_TIMEOUT_ATTEMPTS_PER_CHUNK)
        ) {
          throw err;
        }
      }

      if (retryIndex >= RETRY_BACKOFF_MS.length) throw err;
      const delay = backoffDelayMs(retryIndex, clock.random);
      if (state.sleptMs + delay > MAX_EXTRA_SLEEP_MS) throw err;
      await clock.sleep(delay);
      state.sleptMs += delay;
      retryIndex += 1;
    }
  }
}

export async function retryOnceOnTimeout<T>(
  op: () => Promise<T>,
  isTimeoutResult: (result: T) => boolean,
  clock: Partial<RetryClock> = {},
  delayMs = SNAPSHOT_TIMEOUT_RETRY_MS,
): Promise<T> {
  const sleep = clock.sleep ?? defaultClock.sleep;
  try {
    const first = await op();
    if (!isTimeoutResult(first)) return first;
  } catch (err) {
    if (!isStatementTimeout(err)) throw err;
  }
  await sleep(delayMs);
  return await op();
}

export function supabaseErrorFromUnknown(err: unknown, prefix: string): Error {
  const classified = classifyError(err);
  const error = new Error(
    classified.message ? `${prefix}: ${classified.message}` : prefix,
  );
  Object.assign(error, {
    code: classified.code,
    status: classified.status,
    cause: err,
  });
  return error;
}
