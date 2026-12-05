import { NextRequest } from "next/server"
import { afterEach, describe, expect, it, vi } from "vitest"

describe("wiki extract self-test without Supabase env", () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  it("loads and answers a preview request when Supabase env is unset", async () => {
    vi.stubEnv("VERCEL_ENV", "preview")
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "")
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "")
    vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "")
    vi.stubEnv("CRON_SECRET", "")
    const { GET } = await import("@/app/api/wiki/extract/selftest/route")
    const response = await GET(
      new NextRequest("http://localhost/api/wiki/extract/selftest")
    )
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.ok).toBe(true)
    expect(body.extractor).toBe("pdf-parse")
    expect(body.chars).toBeGreaterThanOrEqual(400)
    expect(body.preview).toContain("Password Reset")
    expect(body.preview.length).toBeLessThanOrEqual(80)
  })
})
