import { createClient } from "@supabase/supabase-js"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

vi.mock("@/lib/wiki-duplicates", async (original) => ({
  ...(await original<typeof import("@/lib/wiki-duplicates")>()),
  detectWikiDuplicates: vi.fn(),
}))
vi.mock("@/lib/ai/provider", () => ({
  createChatResponseWithOpenAI: vi.fn(),
  getChatModel: () => "fake-chat",
}))
import { detectWikiDuplicates } from "@/lib/wiki-duplicates"
import { createChatResponseWithOpenAI } from "@/lib/ai/provider"
import {
  ALERT_RECOMMENDATION_INSTRUCTIONS,
  alertPageHash,
  buildAlertRecommendationPrompt,
  closedPairUnchanged,
  RECOMMENDATION_TIMEOUT_MS,
  scanWikiAlerts,
} from "@/lib/wiki-alert-scan"

beforeEach(() => {
  vi.clearAllMocks()
  vi.stubEnv("OPENAI_API_KEY", "")
})
afterEach(() => vi.unstubAllEnvs())

function scanClient(
  options: {
    watermark?: string | null
    failAlert?: string
    failState?: boolean
    openAlert?: boolean
    failLog?: boolean
  } = {}
) {
  const state =
    options.watermark === undefined
      ? null
      : { last_page_updated_at: options.watermark }
  const stateWrites: Record<string, unknown>[] = []
  const alerts: Record<string, unknown>[] = []
  const actionLogs: Record<string, unknown>[] = []
  const filters: string[] = []
  const pages = [
    { id: "a", title: "Target", current_revision_id: "rev-a" },
    { id: "b", title: "Second", current_revision_id: "rev-b" },
  ]
  const client = {
    from: (table: string) => {
      let operation = "read"
      let values: Record<string, unknown> = {}
      const query = {
        select: () => query,
        eq: () => query,
        neq: () => query,
        gt: () => {
          filters.push(table)
          return query
        },
        lte: () => query,
        or: () => query,
        in: () => query,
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
          if (table === "wiki_alerts" && operation === "update")
            return { data: { id: "existing-alert" }, error: null }
          if (table === "wiki_alert_scan_state" && operation !== "read") {
            stateWrites.push(values)
            if (options.failState)
              return {
                data: null,
                error: {
                  code: "42501",
                  message: "permission denied for table wiki_alert_scan_state",
                  details: "sb_secret_do_not_log",
                },
              }
            return { data: { singleton: true }, error: null }
          }
          return {
            data:
              table === "wiki_alert_scan_state"
                ? state
                : table === "wiki_nodes"
                  ? { updated_at: "2026-11-02T00:00:00Z" }
                  : {
                      blocks: [
                        {
                          id: "block",
                          type: "paragraph",
                          content: [],
                          children: [],
                        },
                      ],
                    },
            error: null,
          }
        },
        single: async () => {
          if (table === "wiki_alerts") {
            if (values.other_page_id === options.failAlert)
              return { data: null, error: new Error("write failed") }
            alerts.push(values)
            return { data: { id: "alert" }, error: null }
          }
          return { data: null, error: null }
        },
        then: (resolve: (value: unknown) => unknown) => {
          if (table === "ai_action_log" && operation === "insert")
            actionLogs.push(values)
          if (table === "wiki_alert_scan_state" && operation !== "read")
            stateWrites.push(values)
          return Promise.resolve({
            data:
              table === "wiki_nodes"
                ? pages
                : table === "wiki_alerts" && options.openAlert
                  ? [{ id: "existing-alert", status: "open", page_id: "a" }]
                  : [],
            error:
              table === "ai_action_log" && options.failLog
                ? new Error("private detail")
                : null,
          }).then(resolve)
        },
      }
      return query
    },
  } as unknown as Parameters<typeof scanWikiAlerts>[0]
  return { client, stateWrites, alerts, actionLogs, filters }
}

function duplicate(revisionId: string, matches = ["c"]) {
  return {
    revisionId,
    passages: [
      {
        blockId: "block",
        passageHash: "hash",
        text: "A source passage for the recommendation.",
        common: false,
        matches: matches.map((pageId) => ({
          pageId,
          revisionId: `rev-${pageId}`,
          title: `Canonical ${pageId}`,
          path: "/wiki/2",
          snippet: "short match",
          text: "A matching canonical passage.",
          score: 1,
          type: "near-exact" as const,
        })),
      },
    ],
  }
}

describe("alerts scan", () => {
  it("manual scans ignore the watermark, while scheduled scans use it", async () => {
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) => duplicate(`rev-${id}`, [])
    )
    const manual = scanClient({ watermark: "2026-11-01T00:00:00Z" })
    expect(await scanWikiAlerts(manual.client, { full: true })).toMatchObject({
      skipped: false,
      pages: 2,
    })
    expect(manual.filters).toEqual([])
    expect(detectWikiDuplicates).toHaveBeenCalledTimes(2)
    vi.mocked(detectWikiDuplicates).mockClear()
    const scheduled = scanClient({ watermark: "2026-11-01T00:00:00Z" })
    await scanWikiAlerts(scheduled.client)
    expect(scheduled.filters).toEqual(["wiki_nodes", "wiki_nodes"])
  })
  it("keeps recommendation instructions stable across pages", () => {
    const firstData = {
      pageTitle: "First page",
      passage: "First passage",
      canonicalTitle: "First canonical page",
      canonicalPath: "/wiki/first",
      match: "First match",
    }
    const first = buildAlertRecommendationPrompt(
      ALERT_RECOMMENDATION_INSTRUCTIONS,
      firstData
    )
    const second = buildAlertRecommendationPrompt(
      ALERT_RECOMMENDATION_INSTRUCTIONS,
      {
        pageTitle: "Second page",
        passage: "Second passage",
        canonicalTitle: "Second canonical page",
        canonicalPath: "/wiki/second",
        match: "Second match",
      }
    )
    const changed = buildAlertRecommendationPrompt(
      `${ALERT_RECOMMENDATION_INSTRUCTIONS}\nNew rule`,
      firstData
    )

    expect(Buffer.from(first.instructions)).toEqual(
      Buffer.from(second.instructions)
    )
    expect(Buffer.from(first.instructions)).not.toEqual(
      Buffer.from(changed.instructions)
    )
    expect(JSON.parse(first.input)).toEqual(firstData)
    expect(JSON.parse(second.input)).toMatchObject({
      pageTitle: "Second page",
      passage: "Second passage",
    })
  })

  it("continues after a page detection error and retains the previous watermark for retry", async () => {
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) => {
        if (id === "a") throw new Error("Page is too large to check at once.")
        return duplicate("rev-b")
      }
    )
    const { client, alerts, actionLogs, stateWrites } = scanClient({
      watermark: "2026-11-01T00:00:00Z",
    })
    const result = await scanWikiAlerts(client)
    expect(result).toMatchObject({
      skipped: false,
      written: 1,
      skippedCount: 1,
      partial: true,
      opened: 1,
      updated: 0,
    })
    expect(alerts).toHaveLength(1)
    expect(actionLogs).toEqual([
      {
        action_type: "alert_recommendation",
        target_page_id: "b",
        target_alert_id: "alert",
        summary: "Recommended replacing a duplicated passage",
      },
    ])
    expect(stateWrites.at(-1)).toMatchObject({
      last_page_updated_at: "2026-11-01T00:00:00Z",
      run_started_at: null,
    })
    expect(stateWrites.at(-1)).not.toHaveProperty("last_success_at")
  })

  it("advances past an ineligible page while scanning other pages", async () => {
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) => (id === "a" ? null : duplicate("rev-b"))
    )
    const { client, alerts, stateWrites } = scanClient({
      watermark: "2026-11-01T00:00:00Z",
    })
    expect(await scanWikiAlerts(client)).toMatchObject({
      written: 1,
      skippedCount: 1,
    })
    expect(alerts).toHaveLength(1)
    expect(stateWrites.at(-1)?.last_page_updated_at).toBe(
      "2026-11-02T00:00:00Z"
    )
  })

  it("returns the work done if the state write fails without logging database details", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) =>
        id === "a" ? duplicate("rev-a") : duplicate("rev-b", [])
    )
    const { client, alerts } = scanClient({ failState: true })
    expect(await scanWikiAlerts(client)).toMatchObject({
      written: 1,
      stateSaved: false,
    })
    expect(alerts).toHaveLength(1)
    expect(log).toHaveBeenCalledWith(
      "Wiki alerts scan state could not be saved",
      {
        code: "42501",
        message: "permission denied for table wiki_alert_scan_state",
      }
    )
    expect(JSON.stringify(log.mock.calls)).not.toContain("sb_secret_do_not_log")
  })

  function postgrestLeaseClient(patch: { status: number; body: string }) {
    const calls: { method: string; or: string | null }[] = []
    const secret = "sb_secret_do_not_log"
    const fetch: typeof globalThis.fetch = async (input, init) => {
      const url = new URL(
        typeof input === "string"
          ? input
          : input instanceof URL
            ? input.href
            : input.url
      )
      const method = init?.method ?? "GET"
      calls.push({ method, or: url.searchParams.get("or") })
      if (!url.pathname.endsWith("/wiki_alert_scan_state"))
        throw new Error(`unexpected ${method} ${url.pathname}`)
      if (method === "GET")
        return Response.json([
          {
            last_page_updated_at: null,
            cursor_page_id: null,
            cursor_updated_at: null,
            pass_started_at: null,
            pass_max_updated_at: null,
            pass_full: false,
            pass_had_failure: false,
            run_started_at: new Date().toISOString(),
          },
        ])
      if (method === "PATCH")
        return new Response(patch.body, {
          status: patch.status,
          headers: { "content-type": "application/json" },
        })
      throw new Error(`unexpected ${method}`)
    }
    const client = createClient("http://127.0.0.1:55621", secret, {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch },
    })
    return {
      client: client as unknown as Parameters<typeof scanWikiAlerts>[0],
      calls,
      secret,
    }
  }

  it("treats a zero-row PostgREST lease update as already in progress", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const { client, calls } = postgrestLeaseClient({ status: 200, body: "[]" })
    expect(await scanWikiAlerts(client)).toEqual({
      skipped: true,
      reason: "in_progress",
    })
    expect(calls.map((call) => call.method)).toEqual(["GET", "PATCH"])
    expect(calls[1]?.or).toContain("run_started_at.is.null")
    expect(calls[1]?.or).toContain('run_started_at.lt."')
    expect(log).not.toHaveBeenCalled()
    expect(detectWikiDuplicates).not.toHaveBeenCalled()
  })

  it("treats a PostgREST object-response miss as in progress", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const { client } = postgrestLeaseClient({
      status: 406,
      body: JSON.stringify({
        code: "PGRST116",
        details: "Results contain 0 rows",
        hint: null,
        message: "JSON object requested, multiple (or no) rows returned",
      }),
    })
    expect(await scanWikiAlerts(client)).toEqual({
      skipped: true,
      reason: "in_progress",
    })
    expect(log).not.toHaveBeenCalled()
  })

  it("logs a PostgREST lease error code and message without the key", async () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    const { client, secret } = postgrestLeaseClient({
      status: 400,
      body: JSON.stringify({
        code: "PGRST100",
        details: "sb_secret_do_not_log",
        hint: "sb_secret_do_not_log",
        message: "failed to parse logic tree",
      }),
    })
    await expect(scanWikiAlerts(client)).rejects.toThrow(
      "Wiki alerts scan state could not be saved"
    )
    expect(log).toHaveBeenCalledWith(
      "Wiki alerts scan state could not be saved",
      { code: "PGRST100", message: "failed to parse logic tree" }
    )
    expect(JSON.stringify(log.mock.calls)).not.toContain(secret)
  })

  it("continues after a pair write fails and does not advance the watermark", async () => {
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) =>
        id === "a" ? duplicate("rev-a", ["c", "d"]) : duplicate("rev-b", [])
    )
    const { client, alerts, actionLogs, stateWrites } = scanClient({
      watermark: "2026-11-01T00:00:00Z",
      failAlert: "c",
    })
    const result = await scanWikiAlerts(client)
    expect(result).toMatchObject({ written: 1, skippedCount: 1 })
    expect(alerts[0].other_page_id).toBe("d")
    expect(actionLogs).toHaveLength(1)
    expect(stateWrites.at(-1)?.last_page_updated_at).toBe(
      "2026-11-01T00:00:00Z"
    )
    expect(stateWrites.at(-1)).not.toHaveProperty("last_success_at")
  })

  it("logs an updated recommendation and keeps scan success if logging fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {})
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) =>
        id === "a" ? duplicate("rev-a") : duplicate("rev-b", [])
    )
    const { client, actionLogs } = scanClient({
      openAlert: true,
      failLog: true,
    })
    expect(await scanWikiAlerts(client)).toMatchObject({
      written: 1,
      opened: 0,
      updated: 1,
      skippedCount: 0,
    })
    expect(actionLogs).toEqual([
      {
        action_type: "alert_recommendation",
        target_page_id: "a",
        target_alert_id: "existing-alert",
        summary: "Recommended replacing a duplicated passage",
      },
    ])
    expect(error).toHaveBeenCalledWith("AI action log write failed")
  })

  it("inserts the first watermark and uses model text without changing the edit", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fake-test-key")
    vi.stubEnv("OPENAI_CHAT_MODEL", "fake-chat")
    vi.mocked(createChatResponseWithOpenAI).mockResolvedValueOnce({
      output_text: JSON.stringify({
        summary:
          "Target repeats content from Canonical c. Keep it on Canonical c and link to it from Target for one source of truth, so the guidance stays consistent.",
        changeNote: "Removed duplicated guidance.",
      }),
    } as Awaited<ReturnType<typeof createChatResponseWithOpenAI>>)
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) =>
        id === "a" ? duplicate("rev-a") : duplicate("rev-b", [])
    )
    const { client, alerts, stateWrites } = scanClient()
    await scanWikiAlerts(client)
    expect(stateWrites.at(-1)).toMatchObject({
      last_success_at: expect.any(String),
      last_page_updated_at: "2026-11-02T00:00:00Z",
      cursor_page_id: null,
      run_started_at: null,
    })
    expect(alerts[0].recommendation).toMatchObject({
      summary:
        "Target repeats content from Canonical c. Keep it on Canonical c and link to it from Target for one source of truth, so the guidance stays consistent.",
      changeNote: "Removed duplicated guidance.",
      blockId: "block",
      baseRevisionId: "rev-a",
      canonicalPath: "/wiki/2",
    })
    expect(createChatResponseWithOpenAI).toHaveBeenCalledTimes(1)
    expect(createChatResponseWithOpenAI).toHaveBeenCalledWith(
      expect.objectContaining({
        instructions: ALERT_RECOMMENDATION_INSTRUCTIONS,
        prompt_cache_key: "wiki-alert-recommendation",
      }),
      { timeoutMs: RECOMMENDATION_TIMEOUT_MS }
    )
    expect(
      vi.mocked(createChatResponseWithOpenAI).mock.calls[0][0].input
    ).toContain("A matching canonical passage.")
  })

  it("falls back when model wording implies the edit already happened", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fake-test-key")
    vi.stubEnv("OPENAI_CHAT_MODEL", "fake-chat")
    vi.mocked(createChatResponseWithOpenAI).mockResolvedValueOnce({
      output_text: JSON.stringify({
        summary:
          "Target was replaced. Keep it on Canonical c and link to it from Target for one source of truth.",
        changeNote: "Consolidated",
      }),
    } as Awaited<ReturnType<typeof createChatResponseWithOpenAI>>)
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) =>
        id === "a" ? duplicate("rev-a") : duplicate("rev-b", [])
    )
    const { client, alerts } = scanClient()
    await scanWikiAlerts(client)
    expect(alerts[0].recommendation).toMatchObject({
      summary:
        "Target repeats content from Canonical c. Keep it on Canonical c and link to it from Target for one source of truth.",
    })
  })

  it("writes the deterministic recommendation if the model fails", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fake-test-key")
    vi.stubEnv("OPENAI_CHAT_MODEL", "fake-chat")
    vi.mocked(createChatResponseWithOpenAI).mockRejectedValueOnce(
      new Error("unavailable")
    )
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) =>
        id === "a" ? duplicate("rev-a") : duplicate("rev-b", [])
    )
    const { client, alerts } = scanClient()
    const result = await scanWikiAlerts(client)
    expect(result).toMatchObject({ written: 1, skippedCount: 1 })
    expect(alerts[0].recommendation).toMatchObject({
      summary:
        "Target repeats content from Canonical c. Keep it on Canonical c and link to it from Target for one source of truth.",
      changeNote: "Consolidated duplicate with Canonical c",
      blockId: "block",
    })
  })

  it("writes the fallback when the recommendation call does not finish", async () => {
    vi.useFakeTimers()
    try {
      vi.stubEnv("OPENAI_API_KEY", "fake-test-key")
      vi.stubEnv("OPENAI_CHAT_MODEL", "fake-chat")
      vi.mocked(createChatResponseWithOpenAI).mockImplementation(
        () => new Promise(() => {})
      )
      vi.mocked(detectWikiDuplicates).mockImplementation(
        async (_client, _user, id) =>
          id === "a" ? duplicate("rev-a") : duplicate("rev-b", [])
      )
      const { client, alerts } = scanClient()
      const pending = scanWikiAlerts(client)
      await vi.advanceTimersByTimeAsync(RECOMMENDATION_TIMEOUT_MS)
      const result = await pending
      expect(result).toMatchObject({ written: 1, skippedCount: 1 })
      expect(alerts[0]?.recommendation).toMatchObject({
        summary:
          "Target repeats content from Canonical c. Keep it on Canonical c and link to it from Target for one source of truth.",
        changeNote: "Consolidated duplicate with Canonical c",
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it("ignores a recommendation rejection that arrives after the timeout", async () => {
    vi.useFakeTimers()
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => {
      unhandled.push(reason)
    }
    process.on("unhandledRejection", onUnhandled)
    const log = vi.spyOn(console, "error").mockImplementation(() => {})
    try {
      vi.stubEnv("OPENAI_API_KEY", "fake-test-key")
      vi.stubEnv("OPENAI_CHAT_MODEL", "fake-chat")
      let rejectRequest: (error: Error) => void = () => {}
      vi.mocked(createChatResponseWithOpenAI).mockImplementation(
        () =>
          new Promise((_, reject) => {
            rejectRequest = reject
          })
      )
      vi.mocked(detectWikiDuplicates).mockImplementation(
        async (_client, _user, id) =>
          id === "a" ? duplicate("rev-a") : duplicate("rev-b", [])
      )
      const { client, alerts } = scanClient()
      const pending = scanWikiAlerts(client)
      await vi.advanceTimersByTimeAsync(RECOMMENDATION_TIMEOUT_MS)
      const result = await pending
      vi.useRealTimers()
      rejectRequest(new Error("late provider failure"))
      await new Promise((resolve) => setTimeout(resolve, 25))
      expect(result).toMatchObject({ written: 1, skippedCount: 1 })
      expect(alerts[0]?.recommendation).toMatchObject({
        summary:
          "Target repeats content from Canonical c. Keep it on Canonical c and link to it from Target for one source of truth.",
      })
      expect(unhandled).toEqual([])
      expect(JSON.stringify(log.mock.calls)).not.toContain(
        "late provider failure"
      )
    } finally {
      process.off("unhandledRejection", onUnhandled)
      vi.useRealTimers()
    }
  })

  it("skips unchanged pages without detecting or writing alerts, but records success", async () => {
    vi.stubEnv("OPENAI_API_KEY", "fake-test-key")
    vi.stubEnv("OPENAI_CHAT_MODEL", "fake-chat")
    const writes: unknown[] = []
    const chain = (table: string) => {
      const query = {
        select: () => query,
        eq: () => query,
        neq: () => query,
        gt: () => query,
        lte: () => query,
        or: () => query,
        order: () => query,
        range: () => query,
        limit: () => query,
        maybeSingle: async () => ({
          data:
            table === "wiki_alert_scan_state"
              ? { last_page_updated_at: "2026-11-01T00:00:00Z" }
              : { updated_at: "2026-11-01T00:00:00Z" },
          error: null,
        }),
        update: (value: unknown) => {
          writes.push(value)
          return query
        },
        then: (resolve: (value: unknown) => unknown) =>
          Promise.resolve({ data: [], error: null }).then(resolve),
      }
      return query
    }
    const client = { from: vi.fn(chain) } as unknown as Parameters<
      typeof scanWikiAlerts
    >[0]
    expect(await scanWikiAlerts(client)).toEqual({
      skipped: true,
      reason: "unchanged",
    })
    expect(detectWikiDuplicates).not.toHaveBeenCalled()
    expect(createChatResponseWithOpenAI).not.toHaveBeenCalled()
    expect(client.from).toHaveBeenCalledWith("wiki_alerts")
    expect(client.from).not.toHaveBeenCalledWith("ai_action_log")
    expect(writes.at(-1)).toMatchObject({
      last_success_at: expect.any(String),
      run_started_at: null,
    })
  })
  it("keeps dismissed or applied pairs closed until either revision changes, in either order", () => {
    const a = alertPageHash("revision-a"),
      b = alertPageHash("revision-b")
    const rows = [
      { status: "dismissed", page_id: "a", page_hash: a, other_page_hash: b },
    ]
    expect(closedPairUnchanged(rows, "a", a, b)).toBe(true)
    expect(closedPairUnchanged(rows, "b", b, a)).toBe(true)
    expect(closedPairUnchanged(rows, "a", alertPageHash("changed"), b)).toBe(
      false
    )
    expect(
      closedPairUnchanged([{ ...rows[0], status: "applied" }], "a", a, b)
    ).toBe(true)
  })
  it("writes an applicable alert, leaves a dismissed pair closed, then reopens after a revision changes", async () => {
    type Row = {
      id: string
      status: string
      page_id: string
      other_page_id: string
      page_hash: string
      other_page_hash: string
      recommendation: unknown
    }
    const rows: Row[] = []
    let revisionId = "rev-a"
    vi.mocked(detectWikiDuplicates).mockImplementation(
      async (_client, _user, id) =>
        id === "a"
          ? {
              revisionId,
              passages: [
                {
                  blockId: "block",
                  passageHash: "passage",
                  text: "duplicate",
                  common: false,
                  matches: [
                    {
                      pageId: "b",
                      revisionId: "rev-b",
                      title: "Canonical",
                      path: "/wiki/2",
                      snippet: "duplicate",
                      text: "duplicate",
                      score: 1,
                      type: "near-exact",
                    },
                  ],
                },
              ],
            }
          : null
    )
    const client = {
      from: (table: string) => {
        let operation = "read"
        let values: Partial<Row> = {}
        const query = {
          select: () => query,
          eq: () => query,
          neq: () => query,
          or: () => query,
          in: () => query,
          order: () => query,
          range: () => query,
          limit: () => query,
          lte: () => query,
          update: (value: Partial<Row>) => {
            operation = "update"
            values = value
            return query
          },
          insert: (value: Partial<Row>) => {
            operation = "insert"
            values = value
            return query
          },
          upsert: async () => ({ error: null }),
          maybeSingle: async () =>
            table === "wiki_alert_scan_state"
              ? { data: { last_page_updated_at: null }, error: null }
              : table === "wiki_nodes"
                ? { data: { updated_at: "2026-11-01T00:00:00Z" }, error: null }
                : table === "wiki_page_revisions"
                  ? {
                      data: {
                        blocks: [
                          {
                            id: "block",
                            type: "paragraph",
                            content: [],
                            children: [],
                          },
                        ],
                      },
                      error: null,
                    }
                  : { data: null, error: null },
          single: async () => {
            if (operation === "insert")
              rows.push({
                id: `alert-${rows.length}`,
                status: "open",
                ...values,
              } as Row)
            return { data: { id: rows.at(-1)?.id }, error: null }
          },
          then: (resolve: (value: unknown) => unknown) =>
            Promise.resolve({
              data:
                table === "wiki_nodes"
                  ? [
                      {
                        id: "a",
                        title: "Target",
                        current_revision_id: revisionId,
                      },
                    ]
                  : table === "wiki_alerts"
                    ? rows
                    : [],
              error: null,
            }).then(resolve),
        }
        return query
      },
    } as unknown as Parameters<typeof scanWikiAlerts>[0]
    await scanWikiAlerts(client)
    expect(rows).toHaveLength(1)
    expect(rows[0].recommendation).toMatchObject({
      version: 2,
      targetPageId: "a",
      baseRevisionId: "rev-a",
      blockId: "block",
      canonicalPath: "/wiki/2",
    })
    rows[0].status = "dismissed"
    await scanWikiAlerts(client)
    expect(rows).toHaveLength(1)
    revisionId = "rev-a-changed"
    await scanWikiAlerts(client)
    expect(rows).toHaveLength(2)
    expect(rows[1].recommendation).toMatchObject({
      baseRevisionId: "rev-a-changed",
    })
  })
})
