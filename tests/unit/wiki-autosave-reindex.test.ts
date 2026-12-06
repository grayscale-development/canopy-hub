import { readFileSync } from "node:fs"

import { describe, expect, it, vi } from "vitest"

import {
  WIKI_REINDEX_THROTTLE_MS,
  applyWikiReindex,
  wikiReindexDecision,
} from "@/lib/wiki-autosave"
import { performWikiAutosave } from "@/lib/wiki-autosave-server"

const now = Date.parse("2026-12-04T12:00:00.000Z")

describe("wiki reindex throttle", () => {
  it("skips a current page and an interval inside five minutes", () => {
    expect(
      wikiReindexDecision({
        reason: "interval",
        contentVersion: 3,
        indexedContentVersion: 3,
        knowledgeIndexedAt: new Date(now).toISOString(),
        now,
      })
    ).toBe("current")
    expect(
      wikiReindexDecision({
        reason: "interval",
        contentVersion: 4,
        indexedContentVersion: 3,
        knowledgeIndexedAt: new Date(now - 60_000).toISOString(),
        now,
      })
    ).toBe("throttled")
    expect(
      wikiReindexDecision({
        reason: "interval",
        contentVersion: 4,
        indexedContentVersion: 3,
        knowledgeIndexedAt: new Date(now - WIKI_REINDEX_THROTTLE_MS).toISOString(),
        now,
      })
    ).toBe("index")
  })

  it("indexes on session end inside the throttle window and does not stamp a failed index", async () => {
    const index = vi.fn(async () => undefined)
    const stamp = vi.fn(async () => undefined)
    const indexed = await applyWikiReindex({
      reason: "session_end",
      contentVersion: 4,
      indexedContentVersion: 3,
      knowledgeIndexedAt: new Date(now - 1000).toISOString(),
      now,
      index,
      stamp,
    })
    expect(indexed).toBe("indexed")
    expect(index).toHaveBeenCalledTimes(1)
    expect(stamp).toHaveBeenCalledWith(4)

    const failing = vi.fn(async () => {
      throw new Error("embed failed")
    })
    const failedStamp = vi.fn(async () => undefined)
    await expect(
      applyWikiReindex({
        reason: "safety_net",
        contentVersion: 5,
        indexedContentVersion: null,
        knowledgeIndexedAt: null,
        now,
        index: failing,
        stamp: failedStamp,
      })
    ).rejects.toThrow("embed failed")
    expect(failedStamp).not.toHaveBeenCalled()
  })

  it("keeps indexing and alert scans out of the autosave write path", () => {
    const server = readFileSync("lib/wiki-autosave-server.ts", "utf8")
    const action = readFileSync("app/wiki/autosave-actions.ts", "utf8")
    const route = readFileSync("app/api/wiki/autosave/route.ts", "utf8")
    for (const source of [server, action, route]) {
      expect(source).not.toContain("indexWikiPage")
      expect(source).not.toContain("scanWikiAlerts")
      expect(source.toLowerCase()).not.toContain("beta.1")
    }
    expect(action).toContain("WIKI_MANAGE_PERMISSION")
    expect(readFileSync("lib/wiki-autosave-reindex.ts", "utf8")).not.toContain(
      "scanWikiAlerts"
    )
  })
})

describe("performWikiAutosave", () => {
  const input = {
    nodeId: "10000000-0000-4000-8000-000000000001",
    expectedVersion: 0,
    blocks: [{ type: "paragraph", content: "Hello" }],
    editorSessionId: "44444444-4444-4444-8444-444444444444",
  }

  it("rejects a non-manager without calling the database", async () => {
    const rpc = vi.fn()
    const result = await performWikiAutosave({
      canManage: false,
      input,
      rpc,
      revalidate: () => undefined,
    })
    expect(result).toMatchObject({ ok: false, code: "forbidden", retryable: false })
    expect(rpc).not.toHaveBeenCalled()
  })

  it("returns conflict without revalidating and revalidates a successful save", async () => {
    const revalidate = vi.fn()
    const conflict = await performWikiAutosave({
      canManage: true,
      input,
      rpc: async () => ({
        data: { ok: false, code: "conflict", content_version: 4, revision_id: "rev" },
        error: null,
      }),
      revalidate,
    })
    expect(conflict).toMatchObject({ ok: false, code: "conflict", retryable: false })
    expect(revalidate).not.toHaveBeenCalled()

    const saved = await performWikiAutosave({
      canManage: true,
      input,
      rpc: async () => ({
        data: JSON.stringify({
          ok: true,
          content_version: "2",
          revision_id: "rev-2",
          coalesced: true,
        }),
        error: null,
      }),
      revalidate,
    })
    expect(saved).toEqual({
      ok: true,
      contentVersion: 2,
      revisionId: "rev-2",
      coalesced: true,
    })
    expect(revalidate).toHaveBeenCalledTimes(1)
  })

  it("treats a permission error from the database as forbidden", async () => {
    const result = await performWikiAutosave({
      canManage: true,
      input,
      rpc: async () => ({ data: null, error: { message: "permission denied" } }),
      revalidate: () => undefined,
    })
    expect(result).toMatchObject({ code: "forbidden", retryable: false })
  })
})
