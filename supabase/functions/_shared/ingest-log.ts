import type { RowAction, TransformedRowResult } from "./types.ts";

const ERROR_LIMIT = 2000;

export function clipErrorMessage(message: string | null | undefined): string | null {
  if (!message) return null;
  const trimmed = message.trim();
  if (!trimmed) return null;
  return trimmed.length > ERROR_LIMIT ? trimmed.slice(0, ERROR_LIMIT) : trimmed;
}

// The sync HTTP body used to lead with sourceConfig. A 500-character slice
// then stored the config and cut off the cause. Read the error field first.
export function errorFromSyncResponse(text: string, status: number): string {
  const trimmed = text.trim();
  if (trimmed) {
    try {
      const body = JSON.parse(trimmed) as { error?: unknown; message?: unknown };
      if (typeof body.error === "string" && body.error.trim()) {
        return clipErrorMessage(body.error) ?? `HTTP ${status}`;
      }
      if (typeof body.message === "string" && body.message.trim()) {
        return clipErrorMessage(body.message) ?? `HTTP ${status}`;
      }
    } catch {
      // Not JSON. Fall through to a short slice of the body.
    }
    return clipErrorMessage(trimmed.slice(0, 500)) ?? `HTTP ${status}`;
  }
  return `HTTP ${status}`;
}

export function ingestLogRecords(input: {
  runId: string;
  sourceConfigId: string;
  sourceKey: string;
  targetTable: string;
  actions: Array<{ action: RowAction; item: TransformedRowResult; errorMessage?: string }>;
}): Array<Record<string, unknown>> {
  const rows: Array<Record<string, unknown>> = [];
  for (const { action, item, errorMessage } of input.actions) {
    // Unchanged rows are counted on sync_runs.skipped_count. Logging each one
    // with a payload is what filled raw.row_ingest_log.
    if (action === "unchanged") continue;
    const record: Record<string, unknown> = {
      run_id: input.runId,
      source_config_id: input.sourceConfigId,
      source_key: input.sourceKey,
      target_table: input.targetTable,
      external_row_key: item.external_row_key ?? "missing-key",
      source_record_hash: item.source_record_hash,
      action,
      error_message: errorMessage ?? null,
    };
    if (action === "failed" || action === "skipped") {
      record.payload = item.row;
    }
    rows.push(record);
  }
  return rows;
}
