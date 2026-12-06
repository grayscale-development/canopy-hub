import { NextResponse } from "next/server"

import { userHasPermissionCode } from "@/lib/permissions"
import { createSupabaseServerClient } from "@/lib/supabase/server"
import { WIKI_MANAGE_PERMISSION } from "@/lib/wiki"
import {
  WIKI_REINDEX_REQUEST_MAX_BYTES,
  isUuid,
  readBoundedRequestJson,
  wikiMutationOriginAllowed,
  type WikiReindexReason,
} from "@/lib/wiki-autosave"
import { redactCronSecrets } from "@/lib/cron-auth"
import { reindexWikiAutosavePage } from "@/lib/wiki-autosave-reindex"

export const runtime = "nodejs"

export async function POST(request: Request) {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  const allowed = await userHasPermissionCode({
    supabase,
    userId: user.id,
    code: WIKI_MANAGE_PERMISSION,
  })
  if (!allowed) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }
  if (!wikiMutationOriginAllowed(request)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 })
  }

  const parsed = await readBoundedRequestJson(request, WIKI_REINDEX_REQUEST_MAX_BYTES)
  if (!parsed.ok) {
    return NextResponse.json(
      { error: parsed.reason === "too_large" ? "Body too large" : "Invalid body" },
      { status: parsed.reason === "too_large" ? 413 : 400 }
    )
  }
  const body =
    parsed.value && typeof parsed.value === "object"
      ? (parsed.value as { nodeId?: unknown; reason?: unknown })
      : null
  const reason = body?.reason
  if (reason !== "interval" && reason !== "session_end") {
    return NextResponse.json({ error: "Invalid reason" }, { status: 400 })
  }
  if (!isUuid(body?.nodeId)) {
    return NextResponse.json({ error: "Invalid page" }, { status: 400 })
  }

  try {
    const result = await reindexWikiAutosavePage({
      nodeId: body.nodeId,
      reason: reason as WikiReindexReason,
    })
    return NextResponse.json(result)
  } catch (error) {
    const message = redactCronSecrets(
      error instanceof Error ? error.message : "Unknown error"
    )
    console.error("Wiki autosave session reindex failed", { message })
    return NextResponse.json({ error: "Unable to reindex this page." }, { status: 500 })
  }
}
