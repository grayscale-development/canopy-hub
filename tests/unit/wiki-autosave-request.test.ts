import { describe, expect, it, vi } from "vitest"

import { cronRequestAuthorized } from "@/lib/cron-auth"
import {
  postWikiAutosave,
  readBoundedRequestJson,
  wikiMutationOriginAllowed,
} from "@/lib/wiki-autosave"

describe("wiki autosave request checks", () => {
  it("rejects an oversized body and a cross-site post", async () => {
    const huge = new Request("https://hub.example/api/wiki/autosave", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "content-length": "100",
        origin: "https://hub.example",
      },
      body: "{}",
    })
    expect((await readBoundedRequestJson(huge, 10)).ok).toBe(false)

    const cross = new Request("https://hub.example/api/wiki/autosave", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://evil.example",
      },
      body: "{}",
    })
    expect(wikiMutationOriginAllowed(cross)).toBe(false)

    const same = new Request("https://hub.example/api/wiki/autosave", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "sec-fetch-site": "same-origin",
      },
      body: "{}",
    })
    expect(wikiMutationOriginAllowed(same)).toBe(true)

    const loopback = new Request("http://localhost:3007/api/wiki/autosave", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        host: "127.0.0.1:3007",
        origin: "http://127.0.0.1:3007",
      },
      body: "{}",
    })
    expect(wikiMutationOriginAllowed(loopback)).toBe(true)
  })

  it("maps HTTP statuses from the autosave route", async () => {
    const fetchMock = vi.fn(async () =>
      Response.json(
        {
          ok: false,
          code: "conflict",
          retryable: false,
          message: "Someone else changed this page. Your changes are still in the editor.",
        },
        { status: 409 }
      )
    )
    vi.stubGlobal("fetch", fetchMock)
    try {
      const result = await postWikiAutosave({ nodeId: "n" })
      expect(result).toMatchObject({ ok: false, code: "conflict", retryable: false })
      const request = fetchMock.mock.calls[0] as unknown as [RequestInfo | URL] | undefined
      expect(String(request?.[0])).toBe("/api/wiki/autosave")
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it("accepts either cron secret the alerts scan already uses", () => {
    vi.stubEnv("CRON_SECRET", "cron-secret")
    vi.stubEnv("CANOPY_ALERTS_SCAN_SECRET", "alerts-secret")
    const cron = new Request("https://hub.example/api/wiki/autosave/reindex-stale", {
      headers: { authorization: "Bearer cron-secret" },
    })
    const alerts = new Request("https://hub.example/api/wiki/autosave/reindex-stale", {
      headers: { authorization: "Bearer alerts-secret" },
    })
    const wrong = new Request("https://hub.example/api/wiki/autosave/reindex-stale", {
      headers: { authorization: "Bearer other" },
    })
    expect(cronRequestAuthorized(cron)).toBe(true)
    expect(cronRequestAuthorized(alerts)).toBe(true)
    expect(cronRequestAuthorized(wrong)).toBe(false)
    vi.unstubAllEnvs()
  })
})
