import "server-only"

import { blockNoteToPlainText } from "@/lib/wiki"
import {
  WIKI_AUTOSAVE_MAX_BYTES,
  isUuid,
  wikiAutosaveFailure,
  wikiEditSeq,
  type WikiAutosaveResult,
} from "@/lib/wiki-autosave"

export type WikiAutosaveInput = {
  nodeId: string
  expectedVersion: number
  blocks: unknown
  editorSessionId: string
  editSeq?: number | null
}

type AutosaveRpc = (args: {
  p_node_id: string
  p_expected_version: number
  p_blocks: unknown
  p_plain_text: string
  p_editor_session_id: string
  p_edit_seq: number | null
}) => PromiseLike<{ data: unknown; error: { message: string } | null }>

function asRecord(value: unknown): Record<string, unknown> | null {
  if (typeof value === "string") {
    try {
      const parsed = JSON.parse(value) as unknown
      if (parsed && typeof parsed === "object") {
        return parsed as Record<string, unknown>
      }
    } catch {
      return null
    }
    return null
  }
  if (value && typeof value === "object") return value as Record<string, unknown>
  return null
}

function asNumber(value: unknown) {
  if (typeof value === "number" && Number.isFinite(value)) return value
  if (typeof value === "string" && value.trim() && Number.isFinite(Number(value))) {
    return Number(value)
  }
  return null
}

function byteLength(value: string) {
  return new TextEncoder().encode(value).length
}

export async function performWikiAutosave({
  canManage,
  input,
  rpc,
  revalidate,
}: {
  canManage: boolean
  input: WikiAutosaveInput
  rpc: AutosaveRpc
  revalidate: () => void
}): Promise<WikiAutosaveResult> {
  if (!canManage) return wikiAutosaveFailure("forbidden")
  if (!isUuid(input.nodeId) || !isUuid(input.editorSessionId)) {
    return wikiAutosaveFailure("invalid")
  }
  if (!Number.isInteger(input.expectedVersion) || input.expectedVersion < 0) {
    return wikiAutosaveFailure("invalid")
  }
  if (!Array.isArray(input.blocks)) return wikiAutosaveFailure("invalid")

  const plainText = blockNoteToPlainText(input.blocks)
  if (
    byteLength(JSON.stringify(input.blocks)) > WIKI_AUTOSAVE_MAX_BYTES ||
    byteLength(plainText) > WIKI_AUTOSAVE_MAX_BYTES
  ) {
    return wikiAutosaveFailure("too_large")
  }

  const { data, error } = await rpc({
    p_node_id: input.nodeId,
    p_expected_version: input.expectedVersion,
    p_blocks: input.blocks,
    p_plain_text: plainText,
    p_editor_session_id: input.editorSessionId,
    p_edit_seq: wikiEditSeq(input.editSeq),
  })
  if (error) {
    const lower = error.message.toLowerCase()
    if (lower.includes("permission") || lower.includes("forbidden")) {
      return wikiAutosaveFailure("forbidden")
    }
    return wikiAutosaveFailure("unavailable")
  }

  const record = asRecord(data)
  if (!record) return wikiAutosaveFailure("unavailable")
  if (record.ok !== true) {
    const code = typeof record.code === "string" ? record.code : "unavailable"
    if (
      code === "forbidden" ||
      code === "not_found" ||
      code === "conflict" ||
      code === "invalid" ||
      code === "too_large"
    ) {
      return wikiAutosaveFailure(code, {
        contentVersion: asNumber(record.content_version) ?? undefined,
        revisionId:
          typeof record.revision_id === "string" ? record.revision_id : null,
      })
    }
    return wikiAutosaveFailure("unavailable")
  }

  const contentVersion = asNumber(record.content_version)
  const revisionId = typeof record.revision_id === "string" ? record.revision_id : ""
  if (contentVersion == null || !revisionId) {
    return wikiAutosaveFailure("unavailable")
  }

  try {
    revalidate()
  } catch {
    // The row is already stored. The next request still reads it if this cache drop fails.
  }

  return {
    ok: true,
    contentVersion,
    revisionId,
    coalesced: record.coalesced === true,
  }
}
