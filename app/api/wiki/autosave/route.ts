import { revalidatePath } from "next/cache"
import { NextResponse } from "next/server"

import { userHasPermissionCode } from "@/lib/permissions"
import { createSupabaseServerClient } from "@/lib/supabase/server"
import { WIKI_MANAGE_PERMISSION } from "@/lib/wiki"
import { wikiAutosaveFailure } from "@/lib/wiki-autosave"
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

  const body = (await request.json().catch(() => null)) as {
    nodeId?: unknown
    expectedVersion?: unknown
    blocks?: unknown
    editorSessionId?: unknown
  } | null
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
    },
    rpc: async (args) => {
      const { data, error } = await supabase.rpc("autosave_wiki_page", args)
      return { data, error }
    },
    revalidate: () => revalidatePath("/wiki", "layout"),
  })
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
