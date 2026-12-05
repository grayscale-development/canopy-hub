import { timingSafeEqual } from "node:crypto"

import { NextResponse, type NextRequest } from "next/server"

import { readWikiSelftestFixture } from "@/lib/wiki-selftest-fixture"
import {
  clipWikiExtractError,
  extractWikiPdfDocument,
} from "@/lib/wiki-extract"

export const runtime = "nodejs"
export const maxDuration = 60

function cronAuthorized(request: Request) {
  const secret = process.env.CRON_SECRET
  const bearer = request.headers
    .get("authorization")
    ?.match(/^Bearer (.+)$/i)?.[1]
  if (!secret || !bearer) return false
  const expected = Buffer.from(secret)
  const actual = Buffer.from(bearer)
  if (expected.length !== actual.length) return false
  return timingSafeEqual(expected, actual)
}

// Session helpers are loaded only when this runs. A preview request must not
// evaluate the Supabase client, which throws when its env is unset.
async function wikiManageAuthorized() {
  const { createSupabaseServerClient } = await import("@/lib/supabase/server")
  const { userHasPermissionCode } = await import("@/lib/permissions")
  const { WIKI_MANAGE_PERMISSION } = await import("@/lib/wiki")
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return false
  return userHasPermissionCode({
    supabase,
    userId: user.id,
    code: WIKI_MANAGE_PERMISSION,
  })
}

export async function GET(request: NextRequest) {
  // Previews sit behind Vercel Authentication. Production and a local
  // process (VERCEL_ENV unset) keep the bearer or a wiki.manage session.
  if (process.env.VERCEL_ENV !== "preview") {
    if (!cronAuthorized(request) && !(await wikiManageAuthorized())) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
    }
  }

  try {
    const bytes = Uint8Array.from(await readWikiSelftestFixture())
    const file = new File([bytes], "it-password-reset-doc.pdf", {
      type: "application/pdf",
    })
    const started = Date.now()
    const extracted = await extractWikiPdfDocument(file)
    const text = extracted.text.trim()
    return NextResponse.json({
      ok: text.length > 0,
      chars: text.length,
      pages: extracted.pages.length,
      ms: Date.now() - started,
      extractor: "pdf-parse",
      preview: text.slice(0, 80),
    })
  } catch (error) {
    return NextResponse.json(
      { ok: false, error: clipWikiExtractError(error) },
      { status: 500 }
    )
  }
}
