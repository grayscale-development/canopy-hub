import { timingSafeEqual } from "node:crypto"

import { NextResponse } from "next/server"

import { reindexStaleWikiPages } from "@/lib/wiki-autosave-reindex"

export const runtime = "nodejs"
export const maxDuration = 300

function authorized(request: Request) {
  const secret = process.env.CRON_SECRET
  const bearer = request.headers.get("authorization")?.match(/^Bearer (.+)$/i)?.[1]
  if (!secret || !bearer) return false
  const expected = Buffer.from(secret)
  const actual = Buffer.from(bearer)
  if (actual.length !== expected.length) return false
  return timingSafeEqual(actual, expected)
}

export async function POST(request: Request) {
  if (!authorized(request)) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  }
  try {
    return NextResponse.json(await reindexStaleWikiPages())
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown error"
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
