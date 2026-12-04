import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/wiki-duplicates", async (original) => ({
  ...(await original<typeof import("@/lib/wiki-duplicates")>()),
  detectWikiDuplicates: vi.fn(),
}))
vi.mock("@/lib/ai/provider", () => ({
  createChatResponseWithOpenAI: vi.fn(),
  getChatModel: () => "fake-chat",
}))

import { detectWikiDuplicates, type DuplicatePage } from "@/lib/wiki-duplicates"
import { scanWikiAlerts } from "@/lib/wiki-alert-scan"

type Alert = {
  id: string
  status: string
  page_id: string
  other_page_id: string
  page_hash: string | null
  other_page_hash: string | null
  recommendation: unknown
  dismissed_by: string | null
  dismissed_at: string | null
}

const block = {
  id: "block",
  type: "paragraph",
  content: [],
  children: [],
}

function pages() {
  return ["p1", "p2", "p3", "p4"].map((id, index) => ({
    id,
    title: `Page ${id}`,
    current_revision_id: `rev-${id}`,
    updated_at: `2026-12-01T00:00:0${index + 1}.000Z`,
  }))
}

function duplicate(id: string) {
  return {
    revisionId: `rev-${id}`,
    passages: [
      {
        blockId: "block",
        passageHash: "hash",
        text: `A source passage for ${id} that is long enough to recommend.`,
        common: false,
        matches: [
          {
            pageId: `other-${id}`,
            revisionId: `rev-other-${id}`,
            title: `Canonical ${id}`,
            path: "/wiki/9",
            snippet: "short match",
            text: "A matching canonical passage for the recommendation.",
            score: 1,
            type: "near-exact" as const,
          },
        ],
      },
    ],
  }
}

function runMarkerMatches(current: unknown, filter: string) {
  const value = typeof current === "string" ? current : null
  const parts = filter.split(/,(?=(?:[^"]*"[^"]*")*[^"]*$)/)
  return parts.some((part) => {
    if (part === "run_started_at.is.null") return value == null
    const less = part.match(/^run_started_at\.lt\."([^"]*)"$/)
    if (less) return value != null && value < less[1]
    const greater = part.match(/^run_started_at\.gt\."([^"]*)"$/)
    if (greater) return value != null && value > greater[1]
    return false
  })
}

function statefulClient(
  initial?: Record<string, unknown>,
  nodes: ReturnType<typeof pages> = pages(),
  options: { failOpenAlerts?: boolean } = {}
) {
  const alerts: Alert[] = []
  const state: Record<string, unknown> = { ...(initial ?? {}) }
  const nodeRows = nodes.map((row) => ({ ...row }))
  let created = !!initial
  const alertCalls: string[] = []
  const orFilters: string[] = []
  const client = {
    schema() {
      return {
        rpc: async (_fn: string, args: { p_kind?: string }) => {
          alertCalls.push(args.p_kind ?? "")
          return { error: null }
        },
      }
    },
    from(table: string) {
      let operation = "read"
      let values: Record<string, unknown> = {}
      const eqs: Record<string, unknown> = {}
      const ins: Record<string, unknown[]> = {}
      const bounds: {
        gt?: { key: string; value: string }
        lte?: { key: string; value: string }
      } = {}
      let orFilter: string | null = null
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => {
          eqs[key] = value
          return query
        },
        neq: () => query,
        gt: (key: string, value: unknown) => {
          bounds.gt = { key, value: String(value) }
          return query
        },
        lte: (key: string, value: unknown) => {
          bounds.lte = { key, value: String(value) }
          return query
        },
        or: (filter: string) => {
          orFilter = filter
          orFilters.push(filter)
          return query
        },
        in: (key: string, value: unknown[]) => {
          ins[key] = value
          return query
        },
        order: () => query,
        range: () => query,
        limit: () => query,
        update: (value: Record<string, unknown>) => {
          operation = "update"
          values = value
          return query
        },
        insert: (value: Record<string, unknown>) => {
          operation = "insert"
          values = value
          return query
        },
        maybeSingle: async () => {
          if (table === "wiki_alert_scan_state") {
            if (operation !== "read") {
              if (
                operation === "update" &&
                orFilter &&
                !runMarkerMatches(state.run_started_at, orFilter)
              )
                return { data: null, error: null }
              if (operation === "insert") {
                created = true
                Object.assign(state, { singleton: true }, values)
              } else Object.assign(state, values)
              return { data: { singleton: true }, error: null }
            }
            return {
              data: created ? { ...state } : null,
              error: null,
            }
          }
          if (table === "wiki_nodes") {
            const latest = nodeRows.reduce<string | null>((max, row) => {
              const value = row.updated_at ?? ""
              return max == null || value > max ? value : max
            }, null)
            return { data: { updated_at: latest }, error: null }
          }
          if (table === "wiki_alerts" && operation === "update") {
            const row = alerts.find((item) => item.id === eqs.id)
            if (row) Object.assign(row, values)
            return { data: row ? { id: row.id } : null, error: null }
          }
          return { data: { blocks: [block] }, error: null }
        },
        single: async () => {
          if (table !== "wiki_alerts" || operation !== "insert")
            return { data: null, error: null }
          const pageId = String(values.page_id)
          const otherId = String(values.other_page_id)
          const pair = [pageId, otherId].sort().join(":")
          const existing = alerts.find(
            (item) =>
              item.status === "open" &&
              [item.page_id, item.other_page_id].sort().join(":") === pair
          )
          if (existing)
            return {
              data: null,
              error: { code: "23505", message: "duplicate open pair" },
            }
          const row: Alert = {
            id: `alert-${alerts.length + 1}`,
            status: "open",
            page_id: pageId,
            other_page_id: otherId,
            page_hash: (values.page_hash as string | null) ?? null,
            other_page_hash: (values.other_page_hash as string | null) ?? null,
            recommendation: values.recommendation,
            dismissed_by: null,
            dismissed_at: null,
          }
          alerts.push(row)
          return { data: { id: row.id }, error: null }
        },
        then: (resolve: (value: unknown) => unknown) => {
          if (table === "wiki_alerts" && operation === "update") {
            for (const row of alerts) {
              if (eqs.id && row.id !== eqs.id) continue
              if (eqs.status && row.status !== eqs.status) continue
              Object.assign(row, values)
            }
          }
          const data =
            table === "wiki_nodes"
              ? nodeRows.filter((page) => {
                  if (
                    bounds.gt &&
                    String(page[bounds.gt.key as "updated_at"] ?? "") <=
                      bounds.gt.value
                  )
                    return false
                  if (
                    bounds.lte &&
                    String(page[bounds.lte.key as "updated_at"] ?? "") >
                      bounds.lte.value
                  )
                    return false
                  return true
                })
              : table === "wiki_alerts" && options.failOpenAlerts
                ? null
                : table === "wiki_alerts"
                  ? alerts.filter((row) => {
                      if (eqs.status && row.status !== eqs.status) return false
                      if (ins.page_id && !ins.page_id.includes(row.page_id))
                        return false
                      if (
                        ins.other_page_id &&
                        !ins.other_page_id.includes(row.other_page_id)
                      )
                        return false
                      return true
                    })
                  : []
          return Promise.resolve({
            data,
            error:
              table === "wiki_alerts" && options.failOpenAlerts
                ? new Error("alerts unavailable")
                : null,
          }).then(resolve)
        },
      }
      return query
    },
  }
  return { client, alerts, state, alertCalls, orFilters }
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(new Date("2026-12-04T14:30:00Z"))
  vi.clearAllMocks()
  vi.stubEnv("OPENAI_API_KEY", "")
  vi.mocked(detectWikiDuplicates).mockImplementation(
    async (_client, _user, id) => {
      vi.setSystemTime(Date.now() + 1_000)
      return duplicate(String(id))
    }
  )
})

afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
})

describe("alerts scan resume", () => {
  it("stops at the time budget, resumes from the cursor, and does not duplicate alerts", async () => {
    const db = statefulClient()
    const client = db.client as unknown as Parameters<typeof scanWikiAlerts>[0]
    const first = await scanWikiAlerts(client, { budgetMs: 1_000 })
    expect(first).toMatchObject({
      skipped: false,
      pages: 1,
      resume: true,
    })
    expect(db.state.cursor_page_id).toBe("p1")
    expect(db.state.last_success_at).toBeUndefined()
    expect(db.alerts).toHaveLength(1)

    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) => duplicate(String(id))
    )
    const second = await scanWikiAlerts(client, { budgetMs: 240_000 })
    expect(second).toMatchObject({ skipped: false, pages: 3 })
    expect(second).not.toHaveProperty("resume")
    expect(db.state.cursor_page_id).toBeNull()
    expect(db.state.pass_started_at).toBeNull()
    expect(db.state.run_started_at).toBeNull()
    expect(typeof db.state.last_success_at).toBe("string")
    expect(db.state.last_page_updated_at).toBe("2026-12-01T00:00:04.000Z")
    expect(db.alerts).toHaveLength(4)
    expect(new Set(db.alerts.map((row) => row.page_id)).size).toBe(4)

    const again = await scanWikiAlerts(client, {
      full: true,
      budgetMs: 240_000,
    })
    expect(again).toMatchObject({ opened: 0, updated: 4, written: 4 })
    expect(db.alerts).toHaveLength(4)
    expect(detectWikiDuplicates).toHaveBeenCalled()
  })

  it("leaves a fresh in-progress run alone and alerts when the marker is stale", async () => {
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) => duplicate(String(id))
    )
    const marker = new Date(Date.now() - 30_000).toISOString()
    const live = statefulClient({
      run_started_at: marker,
    })
    expect(
      await scanWikiAlerts(
        live.client as unknown as Parameters<typeof scanWikiAlerts>[0],
        { budgetMs: 240_000 }
      )
    ).toEqual({ skipped: true, reason: "in_progress" })
    expect(detectWikiDuplicates).not.toHaveBeenCalled()
    expect(live.alertCalls).toEqual([])
    expect(live.state.run_started_at).toBe(marker)

    const soon = statefulClient({
      run_started_at: new Date(Date.now() + 2 * 60_000).toISOString(),
    })
    const soonMarker = soon.state.run_started_at
    expect(
      await scanWikiAlerts(
        soon.client as unknown as Parameters<typeof scanWikiAlerts>[0],
        { budgetMs: 240_000 }
      )
    ).toEqual({ skipped: true, reason: "in_progress" })
    expect(soon.alertCalls).toEqual([])
    expect(soon.state.run_started_at).toBe(soonMarker)

    const stale = statefulClient({
      run_started_at: new Date(Date.now() - 10 * 60_000).toISOString(),
      last_page_updated_at: "2026-11-01T00:00:00.000Z",
    })
    const result = await scanWikiAlerts(
      stale.client as unknown as Parameters<typeof scanWikiAlerts>[0],
      { budgetMs: 240_000 }
    )
    expect(stale.alertCalls).toContain("alerts_scan_failed")
    expect(
      stale.orFilters.some(
        (filter) =>
          filter.includes("run_started_at.is.null") &&
          filter.includes('run_started_at.lt."')
      )
    ).toBe(true)
    expect(result).toMatchObject({ skipped: false })
    expect(stale.state.run_started_at).toBeNull()

    const ahead = statefulClient({
      run_started_at: new Date(Date.now() + 10 * 60_000).toISOString(),
      last_page_updated_at: "2026-11-01T00:00:00.000Z",
    })
    const taken = await scanWikiAlerts(
      ahead.client as unknown as Parameters<typeof scanWikiAlerts>[0],
      { budgetMs: 240_000 }
    )
    expect(ahead.alertCalls).toContain("alerts_scan_failed")
    expect(taken).toMatchObject({ skipped: false })
    expect(ahead.state.run_started_at).toBeNull()
  })

  it("restarts an open pass when the cursor page was deleted", async () => {
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) => duplicate(String(id))
    )
    const db = statefulClient({
      pass_started_at: "2026-12-04T14:00:00.000Z",
      pass_max_updated_at: "2026-12-01T00:00:04.000Z",
      cursor_page_id: null,
      cursor_updated_at: "2026-12-01T00:00:01.000Z",
      run_started_at: null,
    })
    expect(
      await scanWikiAlerts(
        db.client as unknown as Parameters<typeof scanWikiAlerts>[0],
        { budgetMs: 240_000 }
      )
    ).toMatchObject({ pages: 4 })
    expect(db.alerts).toHaveLength(4)
  })

  it("leaves an edit made during the pass for the next run", async () => {
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) => duplicate(String(id))
    )
    const rows = pages()
    rows[3] = { ...rows[3], updated_at: "2026-12-02T00:00:00.000Z" }
    const db = statefulClient(
      {
        pass_started_at: "2026-12-04T14:00:00.000Z",
        pass_max_updated_at: "2026-12-01T00:00:04.000Z",
        cursor_page_id: null,
        cursor_updated_at: null,
        pass_full: false,
        pass_had_failure: false,
        run_started_at: null,
      },
      rows
    )
    const client = db.client as unknown as Parameters<typeof scanWikiAlerts>[0]
    expect(await scanWikiAlerts(client, { budgetMs: 240_000 })).toMatchObject({
      pages: 3,
    })
    expect(db.alerts.map((row) => row.page_id).sort()).toEqual([
      "p1",
      "p2",
      "p3",
    ])
    expect(db.state.last_page_updated_at).toBe("2026-12-01T00:00:04.000Z")
    expect(db.state.pass_started_at).toBeNull()

    expect(await scanWikiAlerts(client, { budgetMs: 240_000 })).toMatchObject({
      pages: 1,
    })
    expect(db.alerts.map((row) => row.page_id)).toContain("p4")
  })

  it("resumes the page that code-unit order places after the cursor", async () => {
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) => {
        vi.setSystemTime(Date.now() + 1_000)
        return duplicate(String(id))
      }
    )
    const db = statefulClient(undefined, [
      {
        id: "frac",
        title: "Frac",
        current_revision_id: "rev-frac",
        updated_at: "2026-12-01T00:00:12.5+00:00",
      },
      {
        id: "plus",
        title: "Plus",
        current_revision_id: "rev-plus",
        updated_at: "2026-12-01T00:00:12+00:00",
      },
    ])
    const client = db.client as unknown as Parameters<typeof scanWikiAlerts>[0]
    expect(await scanWikiAlerts(client, { budgetMs: 1_000 })).toMatchObject({
      pages: 1,
      resume: true,
    })
    expect(db.state.cursor_page_id).toBe("plus")
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) => duplicate(String(id))
    )
    expect(await scanWikiAlerts(client, { budgetMs: 240_000 })).toMatchObject({
      pages: 1,
    })
    expect(db.alerts).toHaveLength(2)
  })

  it("does not advance past a canonical page whose identical copy was not written", async () => {
    const canonical: DuplicatePage = {
      id: "canon",
      title: "Canonical",
      path: "/wiki/canon",
      status: "published",
      createdAt: "2020-01-01T00:00:00.000Z",
      inboundLinks: 1,
    }
    const copy: DuplicatePage = {
      id: "copy",
      title: "Copy",
      path: "/wiki/copy",
      status: "published",
      createdAt: "2024-01-01T00:00:00.000Z",
      inboundLinks: 0,
    }
    vi.mocked(detectWikiDuplicates).mockImplementation(async () => {
      vi.setSystemTime(Date.now() + 20_000)
      return {
        revisionId: "rev-canon",
        page: canonical,
        passages: [
          {
            blockId: "block",
            passageHash: "hash",
            text: "Shared text that is long enough to recommend.",
            common: false,
            matches: [
              {
                pageId: copy.id,
                revisionId: "rev-copy",
                title: copy.title,
                path: copy.path,
                snippet: "Shared text",
                text: "Shared text that is long enough to recommend.",
                score: 1,
                type: "near-exact" as const,
                classification: "identical" as const,
                exact: true,
                page: copy,
              },
            ],
          },
        ],
      }
    })
    const db = statefulClient(undefined, [
      {
        id: "canon",
        title: "Canonical",
        current_revision_id: "rev-canon",
        updated_at: "2026-12-01T00:00:01.000Z",
      },
    ])
    const result = await scanWikiAlerts(
      db.client as unknown as Parameters<typeof scanWikiAlerts>[0],
      { budgetMs: 1_000 }
    )
    expect(db.alerts).toHaveLength(0)
    expect(result).toMatchObject({ pages: 1 })
    expect(db.state.last_page_updated_at).toBeUndefined()
    expect(db.state.pass_started_at).toEqual(expect.any(String))
    expect(db.state.cursor_page_id ?? null).toBeNull()
  })

  it("records a hub alert when identical grouping fails, not when the budget stops first", async () => {
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) => duplicate(String(id))
    )
    const stopped = statefulClient()
    await scanWikiAlerts(
      stopped.client as unknown as Parameters<typeof scanWikiAlerts>[0],
      { budgetMs: 0 }
    )
    expect(stopped.alertCalls).toEqual([])

    const failed = statefulClient(undefined, pages(), { failOpenAlerts: true })
    await scanWikiAlerts(
      failed.client as unknown as Parameters<typeof scanWikiAlerts>[0],
      { budgetMs: 240_000 }
    )
    expect(failed.alertCalls).toContain("alerts_scan_failed")
    expect(failed.state.last_page_updated_at).toBeUndefined()
  })
})
