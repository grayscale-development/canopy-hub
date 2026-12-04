import { MAX_QUEUE_LENGTH, parseQueue } from "./sync-queue.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}

const ID_A = "11111111-1111-4111-8111-111111111111";
const ID_B = "22222222-2222-4222-8222-222222222222";

Deno.test("parseQueue accepts omitted, null, and empty arrays", () => {
  assertEquals(parseQueue(undefined), { ok: true, queue: [] });
  assertEquals(parseQueue(null), { ok: true, queue: [] });
  assertEquals(parseQueue([]), { ok: true, queue: [] });
});

Deno.test("parseQueue accepts canonical UUIDs", () => {
  assertEquals(parseQueue([ID_A, ID_B]), { ok: true, queue: [ID_A, ID_B] });
});

Deno.test("parseQueue rejects non-arrays, non-UUIDs, and oversize lists", () => {
  assertEquals(parseQueue("nope").ok, false);
  assertEquals(parseQueue({ id: ID_A }).ok, false);
  assertEquals(parseQueue([ID_A, "not-a-uuid"]).ok, false);
  assertEquals(parseQueue([ID_A.toUpperCase()]).ok, true);
  assertEquals(parseQueue(["11111111-1111-4111-8111-11111111111"]).ok, false);
  const tooLong = Array.from({ length: MAX_QUEUE_LENGTH + 1 }, () => ID_A);
  assertEquals(parseQueue(tooLong).ok, false);
  const atCap = Array.from({ length: MAX_QUEUE_LENGTH }, () => ID_A);
  assertEquals(parseQueue(atCap).ok, true);
});
