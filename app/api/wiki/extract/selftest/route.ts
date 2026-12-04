import { timingSafeEqual } from "node:crypto"
import { readFile } from "node:fs/promises"
import path from "node:path"

import { NextResponse, type NextRequest } from "next/server"

import { BETA_1_PERMISSION } from "@/lib/permission-codes"
import { userHasPermissionCode } from "@/lib/permissions"
import { createSupabaseServerClient } from "@/lib/supabase/server"
import {
  clipWikiExtractError,
  extractWikiPdfDocument,
} from "@/lib/wiki-extract"
import { WIKI_MANAGE_PERMISSION } from "@/lib/wiki"

export const runtime = "nodejs"
export const maxDuration = 60

const FIXTURE = path.join(
  process.cwd(),
  "tests/fixtures/wiki-samples/it-password-reset-doc.pdf"
)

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

async function adminAuthorized() {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) return false
  const [beta, manage] = await Promise.all([
    userHasPermissionCode({
      supabase,
      userId: user.id,
      code: BETA_1_PERMISSION,
    }),
    userHasPermissionCode({
      supabase,
      userId: user.id,
      code: WIKI_MANAGE_PERMISSION,
    }),
  ])
  return beta && manage
}

export async function GET(request: NextRequest) {
  if (!cronAuthorized(request) && !(await adminAuthorized())) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }

  try {
    const bytes = await readFile(FIXTURE)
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
