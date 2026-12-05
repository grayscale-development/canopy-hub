import { timingSafeEqual } from "node:crypto"
import { after, NextResponse } from "next/server"

import { recordHubAlert } from "@/lib/hub-alerts"
import { createSupabaseAdminClient } from "@/lib/supabase/admin"
import { wikiAlertsJobGate } from "@/lib/wiki-alerts-job-gate"
import { SCAN_CONTINUATION_CAP, scanWikiAlerts } from "@/lib/wiki-alert-scan"

export const runtime = "nodejs"
export const maxDuration = 300

function scheduleContinuation(request: Request, hop: number) {
  const task = async () => {
    try {
      const url = new URL("/api/wiki/alerts/scan", request.url)
      await fetch(url, {
        method: "GET",
        headers: {
          authorization: request.headers.get("authorization") ?? "",
          "x-canopy-alerts-scan-hop": String(hop),
          "x-canopy-alerts-scan-ack": "1",
        },
        signal: AbortSignal.timeout(15_000),
      })
    } catch {
      // The cursor is already saved. The next cron slot continues the pass.
    }
  }
  try {
    after(task)
  } catch {
    void task()
  }
}

async function runAuthorizedScan(
  request: Request,
  admin: ReturnType<typeof createSupabaseAdminClient>,
  secret: string
) {
  const hop = Number(request.headers.get("x-canopy-alerts-scan-hop") ?? "0")
  const safeHop = Number.isInteger(hop) && hop >= 0 ? hop : 0
  try {
    const result = await scanWikiAlerts(admin)
    if ("stateSaved" in result && result.stateSaved === false) {
      await recordHubAlert(
        {
          kind: "alerts_scan_failed",
          message: "Wiki alerts scan finished without saving its place.",
          sourceKey: "wiki_alerts_scan",
        },
        admin
      )
    }
    if ("resume" in result && result.resume && safeHop < SCAN_CONTINUATION_CAP)
      scheduleContinuation(request, safeHop + 1)
    return NextResponse.json(result)
  } catch (error) {
    await recordHubAlert(
      {
        kind: "alerts_scan_failed",
        message: "Wiki alerts scan failed before it could save.",
        sourceKey: "wiki_alerts_scan",
      },
      admin
    )
    // Do not log the error object: providers and Data API errors can contain
    // request bodies, headers, and other sensitive details in extra fields.
    const details = error as { name?: unknown; message?: unknown } | null
    const name = typeof details?.name === "string" ? details.name : "Error"
    const message =
      typeof details?.message === "string" ? details.message : "Unknown error"
    console.error("Wiki alerts scan failed", {
      name,
      message: message.replaceAll(secret, "[redacted]"),
    })
    return NextResponse.json(
      { error: "Unable to scan wiki alerts." },
      { status: 500 }
    )
  }
}

export async function POST(request: Request) {
  const gate = wikiAlertsJobGate()
  if (!gate.allowed)
    return NextResponse.json({ error: gate.reason }, { status: 403 })
  const secret = process.env.CANOPY_ALERTS_SCAN_SECRET
  const bearer = request.headers
    .get("authorization")
    ?.match(/^Bearer (.+)$/i)?.[1]
  const expected = Buffer.from(secret ?? "")
  const actual = Buffer.from(bearer ?? "")
  if (
    !secret ||
    !bearer ||
    actual.length !== expected.length ||
    !timingSafeEqual(actual, expected)
  )
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 })
  const admin = createSupabaseAdminClient()
  // An acknowledged follow-up returns before its scan. The parent only waits
  // for this short response, which keeps after() inside maxDuration.
  if (request.headers.get("x-canopy-alerts-scan-ack") === "1") {
    const task = async () => {
      await runAuthorizedScan(request, admin, secret)
    }
    try {
      after(task)
    } catch {
      void task()
    }
    return NextResponse.json({ accepted: true })
  }
  return runAuthorizedScan(request, admin, secret)
}

export async function GET(request: Request) {
  return POST(request)
}
