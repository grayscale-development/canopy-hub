import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/ai/provider", () => ({
  createChatResponseWithOpenAI: vi.fn(),
  getChatModel: () => "fake-chat",
}))
vi.mock("@/lib/wiki-ai", async (original) => ({
  ...(await original<typeof import("@/lib/wiki-ai")>()),
  embedTexts: vi.fn(async () => []),
}))

import { createChatResponseWithOpenAI } from "@/lib/ai/provider"
import { scanWikiAlerts } from "@/lib/wiki-alert-scan"

const PAGE_COUNT = 130
const PAIR_COUNT = 50

// Old detectWikiDuplicates reloaded the corpus for every page (batch size 100)
// and then read that page's blocks again:
// 1 id query + ceil(130/100) detail queries + ceil(130/100) revision queries + 1
// = 6 * 130 = 780 round trips. Fifty overlap pairs each called OpenAI once.
const OLD_DB_CALLS = 6 * PAGE_COUNT
const OLD_OPENAI_CALLS = PAIR_COUNT

type Alert = {
  id: string
  status: string
  page_id: string
  other_page_id: string
  recommendation: unknown
}

type NodeRow = {
  id: string
  short_id: number
  parent_id: null
  type: "page"
  slug: string
  title: string
  status: "published"
  current_revision_id: string
  created_at: string
  updated_at: string
}

function sample(index: number, min: number, span: number) {
  const unit = ((Math.imul(index + 1, 1664525) + 1013904223) >>> 0) % 10000
  return min + (unit / 9999) * span
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

function prose(label: string) {
  // Tokens include the label, so two pages share trigrams only when the
  // label is the shared pair text. Unique paragraphs then stay below the
  // near-exact line and the pair is an overlap, which calls the model.
  return Array.from({ length: 80 }, (_, word) => `${label}-w${word}`).join(" ")
}

function paragraph(id: string, text: string) {
  return {
    id,
    type: "paragraph",
    props: {},
    content: [{ type: "text", text, styles: {} }],
    children: [],
  }
}

function buildFixture() {
  const nodes: NodeRow[] = []
  const revisions: {
    id: string
    node_id: string
    blocks: unknown[]
  }[] = []
  for (let index = 0; index < PAGE_COUNT; index++) {
    const id = `p${String(index).padStart(4, "0")}`
    const pair = Math.floor(index / 2)
    const paired = index < PAIR_COUNT * 2
    const blocks = [
      paragraph(`h-${id}`, `Heading for handbook page ${index + 1}`),
      ...(paired
        ? [paragraph(`shared-${pair}`, prose(`Shared pair ${pair}`))]
        : []),
      ...Array.from({ length: paired ? 3 : 4 }, (_, part) =>
        paragraph(`u-${id}-${part}`, prose(`Page ${index} part ${part}`))
      ),
    ]
    // Headings are type heading so they are not passages.
    blocks[0] = { ...blocks[0], type: "heading" }
    nodes.push({
      id,
      short_id: index + 1,
      parent_id: null,
      type: "page",
      slug: id,
      title: `Handbook page ${index + 1}`,
      status: "published",
      current_revision_id: `rev-${id}`,
      created_at: "2026-11-01T00:00:00.000Z",
      updated_at: new Date(Date.UTC(2026, 10, 1, 0, 0, index)).toISOString(),
    })
    revisions.push({ id: `rev-${id}`, node_id: id, blocks })
  }
  return { nodes, revisions }
}

function projectOldPath() {
  let dbMs = 0
  let openaiMs = 0
  let index = 0
  for (let call = 0; call < OLD_DB_CALLS; call++)
    dbMs += sample(index++, 150, 250)
  for (let call = 0; call < OLD_OPENAI_CALLS; call++)
    openaiMs += sample(index++, 1000, 2000)
  return { dbMs, openaiMs, totalMs: dbMs + openaiMs }
}

function statefulClient(
  nodes: NodeRow[],
  revisions: { id: string; node_id: string; blocks: unknown[] }[],
  delay: (table: "wiki_nodes" | "wiki_page_revisions") => Promise<void>
) {
  const alerts: Alert[] = []
  const state: Record<string, unknown> = {}
  let created = false
  const reads = { wiki_nodes: 0, wiki_page_revisions: 0 }
  const client = {
    schema() {
      return { rpc: async () => ({ error: null }) }
    },
    from(table: string) {
      let operation = "read"
      let values: Record<string, unknown> = {}
      const eqs: Record<string, unknown> = {}
      const neqs: Record<string, unknown> = {}
      const gts: Record<string, unknown> = {}
      const ltes: Record<string, unknown> = {}
      const ins: Record<string, unknown[]> = {}
      const orders: { key: string; ascending: boolean }[] = []
      let rangeStart = 0
      let rangeEnd = Number.POSITIVE_INFINITY
      let limit: number | undefined
      const query = {
        select: () => query,
        eq: (key: string, value: unknown) => {
          eqs[key] = value
          return query
        },
        neq: (key: string, value: unknown) => {
          neqs[key] = value
          return query
        },
        gt: (key: string, value: unknown) => {
          gts[key] = value
          return query
        },
        lte: (key: string, value: unknown) => {
          ltes[key] = value
          return query
        },
        or: () => query,
        in: (key: string, value: unknown[]) => {
          ins[key] = value
          return query
        },
        order: (key: string, options?: { ascending?: boolean }) => {
          orders.push({ key, ascending: options?.ascending !== false })
          return query
        },
        range: (start: number, end: number) => {
          rangeStart = start
          rangeEnd = end
          return query
        },
        limit: (value: number) => {
          limit = value
          return query
        },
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
        maybeSingle: () => execute(true),
        single: () => execute(true),
        then: (
          resolve: (value: unknown) => unknown,
          reject?: (error: unknown) => unknown
        ) => execute(false).then(resolve, reject),
      }

      function matches(row: Record<string, unknown>) {
        for (const [key, value] of Object.entries(eqs))
          if (row[key] !== value) return false
        for (const [key, value] of Object.entries(neqs))
          if (row[key] === value) return false
        for (const [key, value] of Object.entries(gts))
          if (!(String(row[key]) > String(value))) return false
        for (const [key, value] of Object.entries(ltes))
          if (!(String(row[key]) <= String(value))) return false
        for (const [key, value] of Object.entries(ins))
          if (!value.includes(row[key])) return false
        return true
      }

      function listed() {
        let rows: Record<string, unknown>[] =
          table === "wiki_nodes"
            ? nodes.map((node) => ({ ...node }))
            : table === "wiki_page_revisions"
              ? revisions.map((revision) => ({ ...revision }))
              : table === "wiki_alerts"
                ? alerts.map((alert) => ({ ...alert }))
                : []
        rows = rows.filter((row) => matches(row))
        if (orders.length) {
          rows.sort((left, right) => {
            for (const order of orders) {
              const compared = String(left[order.key] ?? "").localeCompare(
                String(right[order.key] ?? "")
              )
              if (compared !== 0) return order.ascending ? compared : -compared
            }
            return 0
          })
        }
        const end = Math.min(rows.length - 1, rangeEnd)
        rows = rows.slice(rangeStart, end + 1)
        if (limit !== undefined) rows = rows.slice(0, limit)
        return rows
      }

      async function execute(one: boolean) {
        if (table === "wiki_alert_scan_state") {
          if (operation === "insert") {
            created = true
            Object.assign(state, { singleton: true }, values)
          } else if (operation === "update") Object.assign(state, values)
          return {
            data: created ? { singleton: true, ...state } : null,
            error: null,
          }
        }
        if (table === "wiki_alerts" && operation === "insert") {
          const pageId = String(values.page_id)
          const otherId = String(values.other_page_id)
          const pair = [pageId, otherId].sort().join(":")
          if (
            alerts.some(
              (alert) =>
                alert.status === "open" &&
                [alert.page_id, alert.other_page_id].sort().join(":") === pair
            )
          )
            return {
              data: null,
              error: { code: "23505", message: "duplicate open pair" },
            }
          const row: Alert = {
            id: `alert-${alerts.length + 1}`,
            status: "open",
            page_id: pageId,
            other_page_id: otherId,
            recommendation: values.recommendation,
          }
          alerts.push(row)
          return { data: { id: row.id }, error: null }
        }
        if (table === "wiki_alerts" && operation === "update") {
          for (const alert of alerts) {
            if (eqs.id && alert.id !== eqs.id) continue
            if (eqs.status && alert.status !== eqs.status) continue
            Object.assign(alert, values)
          }
          return { data: one ? { id: eqs.id ?? null } : null, error: null }
        }
        if (
          operation === "read" &&
          (table === "wiki_nodes" || table === "wiki_page_revisions")
        ) {
          reads[table] += 1
          await delay(table)
        }
        const rows = listed()
        return {
          data: one ? (rows[0] ?? null) : rows,
          error: null,
        }
      }

      return query
    },
  }
  return { client, alerts, state, reads }
}

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("OPENAI_API_KEY", "measure-only")
  vi.stubEnv("OPENAI_CHAT_MODEL", "fake-chat")
  vi.stubEnv("OPENAI_EMBEDDING_MODEL", "")
})

afterEach(() => {
  vi.unstubAllEnvs()
})

describe("wiki alerts scan measurement", () => {
  it("finishes a 130-page cold pass inside the time box and then skips unchanged pages", async () => {
    const oldPath = projectOldPath()
    expect(oldPath.totalMs).toBeGreaterThan(300_000)

    let delayIndex = 0
    const delays: number[] = []
    let openaiMs = 0
    vi.mocked(createChatResponseWithOpenAI).mockImplementation(async () => {
      const ms = sample(delayIndex++, 1000, 2000)
      openaiMs += ms
      await sleep(ms)
      return {
        output_text: JSON.stringify({
          summary: "Noted in the measurement.",
          changeNote: "Link the duplicate.",
        }),
      } as Awaited<ReturnType<typeof createChatResponseWithOpenAI>>
    })

    const fixture = buildFixture()
    const db = statefulClient(fixture.nodes, fixture.revisions, async () => {
      const ms = sample(delayIndex++, 150, 250)
      delays.push(ms)
      await sleep(ms)
    })
    const client = db.client as unknown as Parameters<typeof scanWikiAlerts>[0]
    const durations: number[] = []
    let result: Awaited<ReturnType<typeof scanWikiAlerts>> | undefined
    for (let invocation = 0; invocation < 8; invocation++) {
      const started = Date.now()
      result = await scanWikiAlerts(client)
      const duration = Date.now() - started
      durations.push(duration)
      expect(duration).toBeLessThan(250_000)
      if (!("resume" in result && result.resume)) break
    }

    expect(result).toMatchObject({ skipped: false })
    expect(db.state.last_success_at).toEqual(expect.any(String))
    expect(db.state.cursor_page_id).toBeNull()
    expect(db.state.run_started_at).toBeNull()
    expect(db.alerts).toHaveLength(PAIR_COUNT)
    expect(
      new Set(
        db.alerts.map((alert) =>
          [alert.page_id, alert.other_page_id].sort().join(":")
        )
      ).size
    ).toBe(PAIR_COUNT)
    expect(db.reads.wiki_page_revisions).toBe(Math.ceil(PAGE_COUNT / 20))
    expect(createChatResponseWithOpenAI).toHaveBeenCalledTimes(PAIR_COUNT)
    const coldNodeCalls = db.reads.wiki_nodes
    const coldRevisionCalls = db.reads.wiki_page_revisions
    const coldDbSleepMs = Math.round(
      delays.reduce((sum, value) => sum + value, 0)
    )
    const coldOpenaiSleepMs = Math.round(openaiMs)

    const incrementalStarted = Date.now()
    const incremental = await scanWikiAlerts(client)
    const incrementalMs = Date.now() - incrementalStarted
    expect(incremental).toEqual({ skipped: true, reason: "unchanged" })
    expect(incrementalMs).toBeLessThan(5_000)
    expect(db.alerts).toHaveLength(PAIR_COUNT)
    expect(createChatResponseWithOpenAI).toHaveBeenCalledTimes(PAIR_COUNT)

    const summary = {
      oldPathMs: Math.round(oldPath.totalMs),
      oldDbMs: Math.round(oldPath.dbMs),
      oldOpenaiMs: Math.round(oldPath.openaiMs),
      invocations: durations.length,
      durationsMs: durations.map((value) => Math.round(value)),
      coldNodeCalls,
      coldRevisionCalls,
      coldDbSleepMs,
      coldOpenaiSleepMs,
      openaiCalls: vi.mocked(createChatResponseWithOpenAI).mock.calls.length,
      incrementalMs: Math.round(incrementalMs),
      alerts: db.alerts.length,
    }
    console.info("[wiki-alerts-scan-measure]", JSON.stringify(summary))
  })
})
