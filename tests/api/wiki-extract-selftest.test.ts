import { readFile } from "node:fs/promises"

import { NextRequest } from "next/server"
import { beforeEach, describe, expect, it, vi } from "vitest"

const state = vi.hoisted(() => ({
  user: null as { id: string } | null,
  codes: [] as string[],
  allowed: new Set<string>(),
  supabaseCalls: 0,
}))

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: async () => {
    state.supabaseCalls += 1
    return {
      auth: {
        getUser: async () => ({ data: { user: state.user } }),
      },
    }
  },
}))

vi.mock("@/lib/permissions", () => ({
  userHasPermissionCode: async ({ code }: { code: string }) => {
    state.codes.push(code)
    return state.allowed.has(code)
  },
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
    state.codes = []
    state.allowed = new Set()
    state.supabaseCalls = 0
    vi.stubEnv("CRON_SECRET", "smoke-cron-secret")
    vi.stubEnv("VERCEL_ENV", "")
  })

  it("does not mention beta.1 or import Supabase at module scope", async () => {
    const source = await readFile(
      "app/api/wiki/extract/selftest/route.ts",
      "utf8"
    )
    expect(source).not.toContain("beta.1")
    expect(source).not.toContain("BETA_1")
    expect(source).not.toMatch(/^import .*supabase/m)
    expect(source).not.toMatch(/^import .*permissions/m)
  })

  it("rejects a missing session and a bad bearer locally and in production", async () => {
    expect((await GET(request())).status).toBe(401)
    expect((await GET(request("Bearer nope"))).status).toBe(401)
    expect((await GET(request("Bearer smoke-cron-secret-x"))).status).toBe(401)

    vi.stubEnv("VERCEL_ENV", "production")
    state.codes = []
    state.supabaseCalls = 0
    expect((await GET(request())).status).toBe(401)
    expect((await GET(request("Bearer nope"))).status).toBe(401)
    expect(state.supabaseCalls).toBe(2)
    expect(state.codes).toEqual([])
  })

  it("extracts the fixture for the cron bearer without a session", async () => {
    vi.stubEnv("VERCEL_ENV", "production")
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
    expect(state.supabaseCalls).toBe(0)
  })

  it("allows a wiki.manage session and ignores a session without it", async () => {
    delete process.env.VERCEL_ENV
    state.user = { id: "admin" }
    state.allowed = new Set(["wiki.manage"])
    const response = await GET(request())
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(body.ok).toBe(true)
    expect(state.codes).toEqual(["wiki.manage"])
    expect(state.supabaseCalls).toBe(1)

    state.codes = []
    state.allowed = new Set()
    expect((await GET(request())).status).toBe(401)
    expect(state.codes).toEqual(["wiki.manage"])
  })

  it("serves the fixture on a preview with no session and no Supabase call", async () => {
    vi.stubEnv("VERCEL_ENV", "preview")
    vi.stubEnv("CRON_SECRET", "")
    const response = await GET(request())
    expect(response.status).toBe(200)
    const body = await response.json()
    expect(Object.keys(body).sort()).toEqual([
      "chars",
      "extractor",
      "ms",
      "ok",
      "pages",
      "preview",
    ])
    expect(body).toMatchObject({ ok: true, extractor: "pdf-parse" })
    expect(body.chars).toBeGreaterThanOrEqual(400)
    expect(body.pages).toBeGreaterThanOrEqual(1)
    expect(body.preview).toContain("Password Reset")
    expect(body.preview.length).toBeLessThanOrEqual(80)
    expect(state.supabaseCalls).toBe(0)
    expect(state.codes).toEqual([])
  })
})
