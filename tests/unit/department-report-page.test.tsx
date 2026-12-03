// @vitest-environment jsdom

import { cleanup, render, screen } from "@testing-library/react"
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest"

const mocks = vi.hoisted(() => ({
  canViewEvents: false,
  loadDepartmentReport: vi.fn(),
  hasPermission: vi.fn(),
  recordHubAlert: vi.fn(async () => undefined),
  supabase: {
    auth: {
      getUser: vi.fn(async () => ({ data: { user: { id: "user-1" } } })),
    },
  },
}))

vi.mock("next/navigation", () => ({ redirect: vi.fn() }))
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseServerClient: vi.fn(async () => mocks.supabase),
}))
vi.mock("@/lib/permissions", () => ({
  userHasPermissionCode: mocks.hasPermission,
}))
vi.mock("@/lib/hub-data", () => ({
  loadDepartmentReport: mocks.loadDepartmentReport,
}))
vi.mock("@/lib/hub-alerts", () => ({
  recordHubAlert: mocks.recordHubAlert,
}))
vi.mock("@/components/app-sidebar", () => ({
  AppSidebar: () => <nav data-testid="app-sidebar">sidebar</nav>,
}))
vi.mock("@/components/department-dashboard/department-dashboard", () => ({
  DepartmentDashboardView: ({
    canViewEvents,
    updatedLabel,
    notice,
  }: {
    canViewEvents: boolean
    updatedLabel: string
    notice: string | null
  }) => (
    <div data-testid="dashboard-view">
      {canViewEvents ? "events visible" : "events hidden"}
      <span>{updatedLabel}</span>
      <span>{notice}</span>
    </div>
  ),
}))

import { DepartmentReportPage } from "@/components/department-dashboard/department-report-page"
import { DEPARTMENT_DASHBOARD_EVENTS_VIEW_PERMISSION } from "@/lib/permission-codes"

afterEach(cleanup)

const ready = {
  status: "ready" as const,
  dashboard: {},
  computedAt: "2026-12-03T16:00:00.000Z",
  freshness: "fresh" as const,
  updatedLabel: "Updated Dec 3, 2026, 9:00 AM America/Phoenix",
  notice: null,
  filterNote: null,
  eventsUnavailable: false,
}

describe("DepartmentReportPage event access", () => {
  beforeEach(() => {
    vi.clearAllMocks()
    mocks.canViewEvents = false
    mocks.hasPermission.mockImplementation(async () => mocks.canViewEvents)
    mocks.loadDepartmentReport.mockResolvedValue(ready)
  })

  it("does not fetch event rows or retain event-only query parameters without permission", async () => {
    render(
      await DepartmentReportPage({
        department: "processing",
        searchParams: Promise.resolve({
          branch: "B1",
          month: "2026-10",
          week: "2026-10-05",
          event: "Funded",
          page: "3",
        }),
      })
    )

    expect(mocks.hasPermission).toHaveBeenCalledWith({
      supabase: mocks.supabase,
      userId: "user-1",
      code: DEPARTMENT_DASHBOARD_EVENTS_VIEW_PERMISSION,
    })
    expect(mocks.loadDepartmentReport).toHaveBeenCalledWith(
      expect.objectContaining({
        department: "processing",
        includeEvents: false,
        query: {
          branchId: "B1",
          eventMonth: null,
          eventWeek: null,
          eventName: null,
          orgId: null,
          page: 1,
        },
      })
    )
    expect(screen.getByTestId("app-sidebar")).toBeVisible()
    expect(screen.getByTestId("dashboard-view")).toHaveTextContent(
      "events hidden"
    )
    expect(screen.getByTestId("dashboard-view")).toHaveTextContent(
      "America/Phoenix"
    )
    expect(screen.queryByText(/Data load failed/)).not.toBeInTheDocument()
  })

  it("retains the event query and renders the event view with permission", async () => {
    mocks.canViewEvents = true

    render(
      await DepartmentReportPage({
        department: "underwriting",
        searchParams: Promise.resolve({ event: "Funded", page: "2" }),
      })
    )

    expect(mocks.loadDepartmentReport).toHaveBeenCalledWith(
      expect.objectContaining({
        department: "underwriting",
        includeEvents: true,
        query: expect.objectContaining({ eventName: "Funded", page: 2 }),
      })
    )
    expect(screen.getByTestId("dashboard-view")).toHaveTextContent(
      "events visible"
    )
  })

  it("keeps the shell and explains an unsupported filter combination", async () => {
    mocks.loadDepartmentReport.mockResolvedValue({ status: "unsupported" })

    render(
      await DepartmentReportPage({
        department: "processing",
        searchParams: Promise.resolve({ branch: "B1", org: "PA1" }),
      })
    )

    expect(
      screen.getByText(/Choose one of branch, organization, or month/)
    ).toBeVisible()
    expect(
      screen.getByRole("link", { name: "Show the report without those filters" })
    ).toHaveAttribute("href", "/reports/processing")
    expect(screen.getByTestId("app-sidebar")).toBeVisible()
    expect(screen.queryByTestId("dashboard-view")).not.toBeInTheDocument()
    expect(screen.queryByText(/Data load failed/)).not.toBeInTheDocument()
  })

  it("keeps the shell when the snapshot is missing or the read fails", async () => {
    mocks.loadDepartmentReport.mockResolvedValue({ status: "missing" })
    const { unmount } = render(
      await DepartmentReportPage({
        department: "processing",
        searchParams: Promise.resolve({}),
      })
    )
    expect(screen.getByText("This report is not ready yet.")).toBeVisible()
    expect(screen.getByTestId("app-sidebar")).toBeVisible()
    unmount()

    mocks.loadDepartmentReport.mockResolvedValue({ status: "failed" })
    render(
      await DepartmentReportPage({
        department: "underwriting",
        searchParams: Promise.resolve({}),
      })
    )
    expect(screen.getByText("This report could not be loaded.")).toBeVisible()
    expect(screen.getByRole("heading", { name: "Underwriting" })).toBeVisible()
    expect(screen.queryByText(/Reference:/)).not.toBeInTheDocument()
  })

  it("hides stale numbers when the report is delayed and keeps the shell", async () => {
    mocks.loadDepartmentReport.mockResolvedValue({
      ...ready,
      freshness: "delayed",
      notice:
        "This report is delayed. Updated Dec 4, 2026, 8:30 AM America/Phoenix.",
    })

    render(
      await DepartmentReportPage({
        department: "processing",
        searchParams: Promise.resolve({}),
      })
    )

    expect(
      screen.getByText(
        "This report is delayed. Updated Dec 4, 2026, 8:30 AM America/Phoenix."
      )
    ).toBeVisible()
    expect(screen.getByTestId("app-sidebar")).toBeVisible()
    expect(screen.queryByTestId("dashboard-view")).not.toBeInTheDocument()
    expect(screen.queryByRole("table")).not.toBeInTheDocument()
  })
})
