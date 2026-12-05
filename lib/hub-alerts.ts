import "server-only"

import { createSupabaseAdminClient } from "@/lib/supabase/admin"

export type HubAlertKind =
  | "page_slow"
  | "snapshot_read_slow"
  | "refresh_slow"
  | "refresh_failed"
  | "sync_failed"
  | "sync_missed_cutoff"
  | "alerts_scan_failed"

type HubAlertWriter = {
  schema: (name: "data") => {
    rpc: (
      fn: "insert_hub_alert",
      args: Record<string, unknown>
    ) => PromiseLike<{ error: { message?: string } | null }>
  }
}

export async function recordHubAlert(
  input: {
    kind: HubAlertKind
    message: string
    sourceKey?: string | null
    department?: string | null
    runId?: string | null
    durationMs?: number | null
  },
  supabase?: HubAlertWriter
): Promise<void> {
  const payload = {
    message: "[hub-alert]",
    kind: input.kind,
    source: input.sourceKey ?? null,
    department: input.department ?? null,
    duration_ms: input.durationMs ?? null,
    detail: input.message,
  }
  console.error(JSON.stringify(payload))
  try {
    const client = supabase ?? createSupabaseAdminClient()
    const { error } = await client
      .schema("data")
      .rpc("insert_hub_alert", {
        p_kind: input.kind,
        p_message: input.message,
        p_source_key: input.sourceKey ?? null,
        p_department: input.department ?? null,
        p_run_id: input.runId ?? null,
        p_duration_ms: input.durationMs ?? null,
        p_details: {},
      })
    if (error) {
      console.error(
        JSON.stringify({
          message: "hub alert insert failed",
          error: error.message ?? "unknown",
          kind: input.kind,
        })
      )
    }
  } catch (error) {
    console.error(
      JSON.stringify({
        message: "hub alert insert failed",
        error: error instanceof Error ? error.message : "unknown",
        kind: input.kind,
      })
    )
  }
}
