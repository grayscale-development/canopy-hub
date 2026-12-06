import { NextResponse } from "next/server"

import { cronRequestAuthorized, redactCronSecrets } from "@/lib/cron-auth"
import { reindexStaleWikiPages } from "@/lib/wiki-autosave-reindex"
import { wikiReindexJobGate } from "@/lib/wiki-reindex-job-gate"

export const runtime = "nodejs"
export const maxDuration = 300

export async function POST(request: Request) {
  const gate = wikiReindexJobGate()
  if (!gate.allowed) {
    return NextResponse.json({ error: gate.reason }, { status: 403 })
  }
  if (!cronRequestAuthorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    return NextResponse.json(await reindexStaleWikiPages())
  } catch (error) {
    const message = redactCronSecrets(
      error instanceof Error ? error.message : "Unknown error"
    )
    console.error("Wiki autosave stale reindex failed", { message })
    return NextResponse.json(
      { error: "Unable to reindex stale wiki pages." },
      { status: 500 }
    )
  }
}

export async function GET(request: Request) {
  return POST(request)
}
