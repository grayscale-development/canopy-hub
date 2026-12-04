import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  allowed: false,
}))

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => ({
    auth: {
      getUser: async () => ({ data: { user: state.user } }),
    },
  }),
}))

vi.mock("@/lib/permissions", () => ({
  userHasPermissionCode: async () => state.allowed,
}))

import { GET } from "@/app/api/wiki/extract/selftest/route"

function request(authorization?: string) {
  return new NextRequest("http://localhost/api/wiki/extract/selftest", {
    headers: authorization ? { authorization } : {},
  })
}

describe("GET /api/wiki/extract/selftest", () => {
  beforeEach(() => {
    state.user = null
    state.allowed = false
    vi.stubEnv("CRON_SECRET", "smoke-cron-secret")
  })

  it("rejects a missing session and a bad bearer", async () => {
    expect((await GET(request())).status).toBe(401)
    expect((await GET(request("Bearer nope"))).status).toBe(401)
    expect((await GET(request("Bearer smoke-cron-secret-x"))).status).toBe(401)
  })

  it("extracts the fixture for the cron bearer without a session", async () => {
    const response = await GET(request("Bearer smoke-cron-secret"))
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body).toMatchObject({
      ok: true,
      extractor: "pdf-parse",
    })
    expect(body.chars).toBeGreaterThanOrEqual(400)
    expect(body.pages).toBeGreaterThanOrEqual(1)
    expect(body.ms).toBeLessThan(5000)
    expect(body.preview).toContain("Password Reset")
    expect(body.preview.length).toBeLessThanOrEqual(80)
    expect(body.preview).not.toContain("loan officer")
    expect(JSON.stringify(body)).not.toContain("loan officer")
  })

  it("allows a wiki admin session", async () => {
    state.user = { id: "admin" }
    state.allowed = true
    const response = await GET(request())
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.ok).toBe(true)
  })
})
