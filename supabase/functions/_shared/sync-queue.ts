export const MAX_QUEUE_LENGTH = 50;

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type ParsedQueue =
  | { ok: true; queue: string[] }
  | { ok: false; error: string };

export function isCanonicalUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export function parseQueue(value: unknown): ParsedQueue {
  if (value === undefined || value === null) {
    return { ok: true, queue: [] };
  }
  if (!Array.isArray(value)) {
    return { ok: false, error: "queue must be an array of source config UUIDs" };
  }
  if (value.length > MAX_QUEUE_LENGTH) {
    return {
      ok: false,
      error: `queue cannot contain more than ${MAX_QUEUE_LENGTH} entries`,
    };
  }
  const queue: string[] = [];
  for (const entry of value) {
    if (typeof entry !== "string" || !isCanonicalUuid(entry)) {
      return { ok: false, error: "queue entries must be canonical UUIDs" };
    }
    queue.push(entry);
  }
  return { ok: true, queue };
}
