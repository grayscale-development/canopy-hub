import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

import type { DepartmentDashboardQuery } from "@/lib/department-dashboard"

const mocks = vi.hoisted(() => ({
  createClient: vi.fn(),
  recordHubAlert: vi.fn(async () => undefined),
}))

vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: mocks.createClient,
}))

vi.mock("@/lib/hub-alerts", () => ({
  recordHubAlert: mocks.recordHubAlert,
}))

import { loadDepartmentReport } from "@/lib/hub-data"

const query: DepartmentDashboardQuery = {
  branchId: null,
  eventMonth: null,
  eventWeek: null,
  eventName: null,
  orgId: null,
  page: 1,
}

const payload = {
  department: "processing",
  window_start: "2025-11-01",
  window_end: "2026-10-31",
  filters: {
    branches: [{ id: "B1", label: "North" }],
    months: [{ id: "2026-10-01", label: "Oct 2026" }],
    weeks: [{ id: "2026-10-05", label: "Oct 5, 2026" }],
    events: [{ id: "Funded", label: "Funded" }],
    orgs: [{ id: "PA1", label: "Org One" }],
  },
  employees: [],
  organizations: [],
  events: {
    total: 4,
    limit: 0,
    offset: 0,
    rows: [],
  },
}

const eventPage = {
  total: 1,
  limit: 100,
  offset: 0,
  rows: [{ app_id: "LN1", event: "Funded", event_date: "2026-10-15" }],
}

function snapshotClient(input: {
  snapshot: { data: unknown; error: { message: string } | null }
  events?: { data: unknown; error: { message: string } | null }
}) {
  const request = {
    select: vi.fn(),
    eq: vi.fn(),
    is: vi.fn(),
    maybeSingle: vi.fn(async () => input.snapshot),
  }
  request.select.mockReturnValue(request)
  request.eq.mockReturnValue(request)
  request.is.mockReturnValue(request)
  return {
    schema: vi.fn(() => ({
      from: vi.fn(() => request),
      rpc: vi.fn(async (name: string) => {
        if (name !== "get_department_dashboard_events") {
          throw new Error(`Unexpected RPC ${name}`)
        }
        return input.events ?? { data: eventPage, error: null }
      }),
    })),
  }
}

function queueClients(
  ...clients: Array<ReturnType<typeof snapshotClient>>
) {
  mocks.createClient.mockImplementation(async () => {
    const next = clients.shift()
    if (!next) throw new Error("Unexpected Supabase client")
    return next
  })
}

describe("loadDepartmentReport", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.DASHBOARD_SNAPSHOT_FORCE_READ_FAILURE
  })

  afterEach(() => {
    vi.restoreAllMocks()
    delete process.env.DASHBOARD_SNAPSHOT_FORCE_READ_FAILURE
  })

  it("reads one snapshot row and does not call the live dashboard RPC", async () => {
    queueClients(
      snapshotClient({
        snapshot: {
          data: { payload, computed_at: "2026-12-03T16:00:00.000Z" },
          error: null,
        },
      }),
      snapshotClient({
        snapshot: { data: null, error: null },
        events: { data: eventPage, error: null },
      })
    )

    const report = await loadDepartmentReport({
      department: "processing",
      query: { ...query, branchId: "B1", eventWeek: "2026-10-05" },
      includeEvents: true,
      now: new Date("2026-12-03T18:00:00.000Z"),
    })

    expect(report.status).toBe("ready")
    if (report.status !== "ready") return
    expect(report.dashboard.filters.branches).toEqual([
      { id: "B1", label: "North" },
    ])
    expect(report.dashboard.events.rows).toEqual([
      expect.objectContaining({ appId: "LN1", eventName: "Funded" }),
    ])
    expect(report.filterNote).toContain("Week and event filters")
    expect(report.updatedLabel).toContain("America/Phoenix")
    expect(report.notice).toBeNull()
    expect(mocks.createClient).toHaveBeenCalledTimes(2)
  })

  it("empties event filters when the caller cannot view events", async () => {
    queueClients(
      snapshotClient({
        snapshot: {
          data: { payload, computed_at: "2026-12-03T16:00:00.000Z" },
          error: null,
        },
      })
    )

    const report = await loadDepartmentReport({
      department: "processing",
      query: {
        ...query,
        branchId: "B1",
        eventWeek: "2026-10-05",
        eventName: "Funded",
      },
      includeEvents: false,
      now: new Date("2026-12-03T18:00:00.000Z"),
    })

    expect(report.status).toBe("ready")
    if (report.status !== "ready") return
    expect(report.dashboard.events).toEqual({
      total: 0,
      limit: 0,
      offset: 0,
      rows: [],
    })
    expect(report.dashboard.filters.months).toEqual([])
    expect(report.dashboard.filters.weeks).toEqual([])
    expect(report.dashboard.filters.events).toEqual([])
    expect(report.dashboard.filters.branches).toEqual([
      { id: "B1", label: "North" },
    ])
    expect(mocks.createClient).toHaveBeenCalledTimes(1)
  })

  it("retries a failed snapshot read once", async () => {
    queueClients(
      snapshotClient({
        snapshot: { data: null, error: { message: "timeout" } },
      }),
      snapshotClient({
        snapshot: {
          data: { payload, computed_at: "2026-12-03T16:00:00.000Z" },
          error: null,
        },
      })
    )

    const report = await loadDepartmentReport({
      department: "processing",
      query,
      includeEvents: false,
      now: new Date("2026-12-03T18:00:00.000Z"),
    })

    expect(report.status).toBe("ready")
    expect(mocks.createClient).toHaveBeenCalledTimes(2)
  })

  it("returns failed after the retry and does not fall back to the live RPC", async () => {
    queueClients(
      snapshotClient({
        snapshot: { data: null, error: { message: "timeout" } },
      }),
      snapshotClient({
        snapshot: { data: null, error: { message: "timeout again" } },
      })
    )

    const report = await loadDepartmentReport({
      department: "processing",
      query,
      includeEvents: true,
    })

    expect(report).toEqual({ status: "failed" })
    expect(mocks.createClient).toHaveBeenCalledTimes(2)
  })

  it("returns missing when no snapshot row exists", async () => {
    queueClients(
      snapshotClient({
        snapshot: { data: null, error: null },
      })
    )

    const report = await loadDepartmentReport({
      department: "underwriting",
      query,
      includeEvents: false,
    })

    expect(report).toEqual({ status: "missing" })
  })

  it("refuses a branch plus organization without reading another snapshot", async () => {
    const report = await loadDepartmentReport({
      department: "processing",
      query: { ...query, branchId: "B1", orgId: "PA1" },
    })

    expect(report).toEqual({ status: "unsupported" })
    expect(mocks.createClient).not.toHaveBeenCalled()
  })

  it("marks a snapshot past the next business day as delayed and skips the event query", async () => {
    queueClients(
      snapshotClient({
        snapshot: {
          data: { payload, computed_at: "2026-12-04T18:00:00.000Z" },
          error: null,
        },
      })
    )

    const report = await loadDepartmentReport({
      department: "processing",
      query,
      includeEvents: true,
      now: new Date("2026-12-08T15:00:00.000Z"),
    })

    expect(report.status).toBe("ready")
    if (report.status !== "ready") return
    expect(report.freshness).toBe("delayed")
    expect(report.notice).toBe(
      "This report is delayed. Updated Dec 4, 2026, 11:00 AM America/Phoenix."
    )
    expect(report.dashboard.events.rows).toEqual([])
    expect(mocks.createClient).toHaveBeenCalledTimes(1)
  })

  it("keeps the summary when the event query fails", async () => {
    queueClients(
      snapshotClient({
        snapshot: {
          data: { payload, computed_at: "2026-12-03T16:00:00.000Z" },
          error: null,
        },
      }),
      snapshotClient({
        snapshot: { data: null, error: null },
        events: { data: null, error: { message: "canceling statement" } },
      })
    )

    const report = await loadDepartmentReport({
      department: "processing",
      query,
      includeEvents: true,
      now: new Date("2026-12-03T18:00:00.000Z"),
    })

    expect(report.status).toBe("ready")
    if (report.status !== "ready") return
    expect(report.eventsUnavailable).toBe(true)
    expect(report.dashboard.events.rows).toEqual([])
  })

  it("alerts when a snapshot read takes longer than 3 seconds", async () => {
    const stamps = [0, 0, 4_001, 4_001]
    let calls = 0
    vi.spyOn(Date, "now").mockImplementation(
      () => stamps[Math.min(calls++, stamps.length - 1)] ?? 0
    )
    queueClients(
      snapshotClient({
        snapshot: {
          data: { payload, computed_at: "2026-12-03T16:00:00.000Z" },
          error: null,
        },
      })
    )

    await loadDepartmentReport({
      department: "processing",
      query,
      includeEvents: false,
      now: new Date("2026-12-03T18:00:00.000Z"),
    })

    expect(mocks.recordHubAlert).toHaveBeenCalledWith(
      expect.objectContaining({
        kind: "snapshot_read_slow",
        department: "processing",
        durationMs: 4001,
      })
    )
  })

  it("does not alert a snapshot read of exactly 3 seconds", async () => {
    const stamps = [0, 0, 3_000, 3_000]
    let calls = 0
    vi.spyOn(Date, "now").mockImplementation(
      () => stamps[Math.min(calls++, stamps.length - 1)] ?? 0
    )
    queueClients(
      snapshotClient({
        snapshot: {
          data: { payload, computed_at: "2026-12-03T16:00:00.000Z" },
          error: null,
        },
      })
    )

    await loadDepartmentReport({
      department: "processing",
      query,
      includeEvents: false,
      now: new Date("2026-12-03T18:00:00.000Z"),
    })

    expect(mocks.recordHubAlert).not.toHaveBeenCalled()
  })

  it("fails both attempts when the dev read-failure flag is set", async () => {
    process.env.DASHBOARD_SNAPSHOT_FORCE_READ_FAILURE = "1"

    const report = await loadDepartmentReport({
      department: "processing",
      query,
      includeEvents: true,
    })

    expect(report).toEqual({ status: "failed" })
    expect(mocks.createClient).not.toHaveBeenCalled()
  })
})
