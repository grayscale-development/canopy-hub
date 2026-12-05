import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  admin: vi.fn(),
  scan: vi.fn(),
  alert: vi.fn(),
}))
vi.mock("@/lib/supabase/admin", () => ({
  createSupabaseAdminClient: state.admin,
}))
vi.mock("@/lib/wiki-alert-scan", () => ({
  scanWikiAlerts: state.scan,
  SCAN_CONTINUATION_CAP: 6,
}))
vi.mock("@/lib/hub-alerts", () => ({ recordHubAlert: state.alert }))
import { GET, POST } from "@/app/api/wiki/alerts/scan/route"

const request = (secret = "test-secret") =>
  new Request("http://localhost", {
    method: "POST",
    headers: { authorization: `Bearer ${secret}` },
  })
beforeEach(() => {
  vi.stubEnv(
    "NEXT_PUBLIC_SUPABASE_URL",
    "https://lnzxjlsojwwnkqxzhizj.supabase.co"
  )
  vi.stubEnv("CANOPY_ALLOW_STAGING_ALERTS_JOB", "true")
  vi.stubEnv("CANOPY_ALERTS_SCAN_SECRET", "test-secret")
  state.admin.mockReset().mockReturnValue({})
  state.alert.mockReset().mockResolvedValue(undefined)
  state.scan
    .mockReset()
    .mockResolvedValue({ skipped: true, reason: "unchanged" })
})
afterEach(() => vi.unstubAllEnvs())
describe("alerts scan route gate", () => {
  it("rejects production and missing staging flag before creating a client", async () => {
    vi.stubEnv(
      "NEXT_PUBLIC_SUPABASE_URL",
      "https://rvwmxbuycfbmntxkovmn.supabase.co"
    )
    vi.stubEnv("CANOPY_ALLOW_PRODUCTION_ALERTS_JOB", undefined)
    expect((await POST(request())).status).toBe(403)
    vi.stubEnv(
      "NEXT_PUBLIC_SUPABASE_URL",
      "https://lnzxjlsojwwnkqxzhizj.supabase.co"
    )
    vi.stubEnv("CANOPY_ALLOW_STAGING_ALERTS_JOB", undefined)
    expect((await POST(request())).status).toBe(403)
    expect(state.admin).not.toHaveBeenCalled()
    expect(state.scan).not.toHaveBeenCalled()
    expect(state.alert).not.toHaveBeenCalled()
  })
  it("requires the configured secret before opening the database", async () => {
    expect((await POST(request("wrong"))).status).toBe(401)
    vi.stubEnv("CANOPY_ALERTS_SCAN_SECRET", "")
    expect((await POST(request())).status).toBe(401)
    expect(state.admin).not.toHaveBeenCalled()
  })
  it("returns the scan result after both checks", async () => {
    const response = await POST(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      skipped: true,
      reason: "unchanged",
    })
  })
  it("accepts GET with the same gate and secret so a Vercel Cron can trigger it", async () => {
    const response = await GET(request())
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({
      skipped: true,
      reason: "unchanged",
    })
    expect(state.scan).toHaveBeenCalledTimes(1)
  })
  it("logs only the error name and message, redacting the scan secret", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const failure = Object.assign(
      new Error("Data API unavailable: test-secret"),
      {
        body: "private page body",
        headers: { authorization: "Bearer private-token" },
      }
    )
    state.scan.mockRejectedValueOnce(failure)
    const response = await POST(request())
    expect(response.status).toBe(500)
    expect(await response.json()).toEqual({
      error: "Unable to scan wiki alerts.",
    })
    expect(log).toHaveBeenCalledWith("Wiki alerts scan failed", {
      name: "Error",
      message: "Data API unavailable: [redacted]",
    })
    expect(JSON.stringify(log.mock.calls)).not.toMatch(
      /private page body|private-token|test-secret/
    )
    expect(state.alert).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "alerts_scan_failed" }),
      expect.anything()
    )
  })
  it("asks a follow-up to acknowledge before that follow-up scans", async () => {
    const fetchMock = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(
        new Response(JSON.stringify({ accepted: true }), { status: 200 })
      )
    state.scan.mockResolvedValue({
      skipped: false,
      resume: true,
      pages: 1,
    })
    const response = await POST(request())
    expect(response.status).toBe(200)
    await vi.waitFor(() => expect(fetchMock).toHaveBeenCalled())
    const init = fetchMock.mock.calls[0]?.[1]
    const headers = new Headers(init?.headers)
    expect(headers.get("x-canopy-alerts-scan-ack")).toBe("1")
    expect(headers.get("authorization")).toBe("Bearer test-secret")
    expect(headers.get("x-canopy-alerts-scan-hop")).toBe("1")
    expect(init?.method).toBe("GET")
    fetchMock.mockRestore()
  })
  it("returns before an acknowledged follow-up finishes scanning", async () => {
    let started = false
    let release: (value: unknown) => void = () => {}
    state.scan.mockImplementation(
      () =>
        new Promise((resolve) => {
          started = true
          release = resolve
        })
    )
    const response = await GET(
      new Request("http://localhost", {
        method: "GET",
        headers: {
          authorization: "Bearer test-secret",
          "x-canopy-alerts-scan-ack": "1",
          "x-canopy-alerts-scan-hop": "1",
        },
      })
    )
    expect(response.status).toBe(200)
    expect(await response.json()).toEqual({ accepted: true })
    expect(started).toBe(true)
    expect(state.scan).toHaveBeenCalledTimes(1)
    release({ skipped: true, reason: "unchanged" })
    await Promise.resolve()
  })
  it("still requires the secret on an acknowledged follow-up", async () => {
    const response = await POST(
      new Request("http://localhost", {
        method: "POST",
        headers: { "x-canopy-alerts-scan-ack": "1" },
      })
    )
    expect(response.status).toBe(401)
    expect(state.scan).not.toHaveBeenCalled()
  })
})
