import { revalidatePath } from "next/cache"
import { NextResponse } from "next/server"

import { userHasPermissionCode } from "@/lib/permissions"
import { createSupabaseServerClient } from "@/lib/supabase/server"
import { WIKI_MANAGE_PERMISSION } from "@/lib/wiki"
import { redactCronSecrets } from "@/lib/cron-auth"
import {
  WIKI_AUTOSAVE_REQUEST_MAX_BYTES,
  readBoundedRequestJson,
  wikiAutosaveFailure,
  wikiEditSeq,
  wikiMutationOriginAllowed,
} from "@/lib/wiki-autosave"
import { reindexWikiAutosavePage } from "@/lib/wiki-autosave-reindex"
import { performWikiAutosave } from "@/lib/wiki-autosave-server"

export const runtime = "nodejs"

export async function POST(request: Request) {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) {
    return NextResponse.json(wikiAutosaveFailure("forbidden"), { status: 401 })
  }
  const allowed = await userHasPermissionCode({
    supabase,
    userId: user.id,
    code: WIKI_MANAGE_PERMISSION,
  })
  if (!allowed) {
    return NextResponse.json(wikiAutosaveFailure("forbidden"), { status: 403 })
  }
  if (!wikiMutationOriginAllowed(request)) {
    return NextResponse.json(wikiAutosaveFailure("forbidden"), { status: 403 })
  }

  const parsed = await readBoundedRequestJson(request, WIKI_AUTOSAVE_REQUEST_MAX_BYTES)
  if (!parsed.ok) {
    return NextResponse.json(
      wikiAutosaveFailure(parsed.reason === "too_large" ? "too_large" : "invalid"),
      { status: parsed.reason === "too_large" ? 413 : 400 }
    )
  }
  const body =
    parsed.value && typeof parsed.value === "object"
      ? (parsed.value as {
          nodeId?: unknown
          expectedVersion?: unknown
          blocks?: unknown
          editorSessionId?: unknown
          editSeq?: unknown
          reindex?: unknown
        })
      : null
  if (!body) {
    return NextResponse.json(wikiAutosaveFailure("invalid"), { status: 400 })
  }

  const result = await performWikiAutosave({
    canManage: true,
    input: {
      nodeId: typeof body.nodeId === "string" ? body.nodeId : "",
      expectedVersion:
        typeof body.expectedVersion === "number" ? body.expectedVersion : Number.NaN,
      blocks: body.blocks,
      editorSessionId:
        typeof body.editorSessionId === "string" ? body.editorSessionId : "",
      editSeq: wikiEditSeq(body.editSeq),
    },
    rpc: async (args) => {
      const { data, error } = await supabase.rpc("autosave_wiki_page", args)
      return { data, error }
    },
    revalidate: () => revalidatePath("/wiki", "layout"),
  })
  if (result.ok && body.reindex === true && typeof body.nodeId === "string") {
    try {
      await reindexWikiAutosavePage({ nodeId: body.nodeId, reason: "session_end" })
    } catch (error) {
      const message = redactCronSecrets(
        error instanceof Error ? error.message : "Unknown error"
      )
      console.error("Wiki autosave session reindex failed", {
        message: message.slice(0, 300),
      })
    }
  }
  const status = result.ok
    ? 200
    : result.code === "forbidden"
      ? 403
      : result.code === "too_large"
        ? 413
        : result.code === "conflict"
          ? 409
          : result.retryable
            ? 503
            : 400
  return NextResponse.json(result, { status })
}
