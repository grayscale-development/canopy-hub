import { errorFromSyncResponse, ingestLogRecords } from "./ingest-log.ts";

function assertEquals(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw new Error(
      `Expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`,
    );
  }
}
import type { TransformedRowResult } from "./types.ts";

function item(key: string | null, hash = "abc"): TransformedRowResult {
  return {
    external_row_key: key,
    source_record_hash: hash,
    row: { loan_number: key, raw_payload: { secret: true } },
  };
}

Deno.test("ingest logs skip unchanged rows and omit payloads for writes", () => {
  const rows = ingestLogRecords({
    runId: "run-1",
    sourceConfigId: "cfg-1",
    sourceKey: "production_data",
    targetTable: "raw.production_data",
    actions: [
      { action: "unchanged", item: item("LN-1") },
      { action: "inserted", item: item("LN-2") },
      { action: "updated", item: item("LN-3") },
      { action: "failed", item: item("LN-4"), errorMessage: "bad row" },
      { action: "skipped", item: item(null), errorMessage: "missing key" },
    ],
  });

  assertEquals(rows.map((row) => row.action), [
    "inserted",
    "updated",
    "failed",
    "skipped",
  ]);
  assertEquals(rows[0].payload, undefined);
  assertEquals(rows[1].payload, undefined);
  assertEquals((rows[2].payload as { loan_number: string }).loan_number, "LN-4");
  assertEquals(rows[3].external_row_key, "missing-key");
  assertEquals(rows[3].payload !== undefined, true);
});

Deno.test("sync error text leads with the error, not sourceConfig", () => {
  const body = JSON.stringify({
    error: "canceling statement due to statement timeout",
    sourceConfig: { app_id: "x".repeat(800), object_id: "y" },
  });
  assertEquals(
    errorFromSyncResponse(body, 500),
    "canceling statement due to statement timeout",
  );
  assertEquals(errorFromSyncResponse("", 502), "HTTP 502");
});
