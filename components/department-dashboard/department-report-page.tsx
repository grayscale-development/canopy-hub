import Link from "next/link"
import { redirect } from "next/navigation"
import type { ReactNode } from "react"

import { AppSidebar } from "@/components/app-sidebar"
import { DepartmentDashboardView } from "@/components/department-dashboard/department-dashboard"
import {
  Breadcrumb,
  BreadcrumbItem,
  BreadcrumbList,
  BreadcrumbPage,
} from "@/components/ui/breadcrumb"
import { Separator } from "@/components/ui/separator"
import {
  SidebarInset,
  SidebarProvider,
  SidebarTrigger,
} from "@/components/ui/sidebar"
import {
  DEPARTMENT_DASHBOARDS,
  parseDepartmentDashboardQuery,
  type DepartmentId,
} from "@/lib/department-dashboard"
import { loadDepartmentReport } from "@/lib/hub-data"
import { DEPARTMENT_DASHBOARD_EVENTS_VIEW_PERMISSION } from "@/lib/permission-codes"
import { userHasPermissionCode } from "@/lib/permissions"
import { createSupabaseServerClient } from "@/lib/supabase/server"

function ReportMessage({
  title,
  message,
  actionHref,
  actionLabel,
}: {
  title: string
  message: string
  actionHref?: string
  actionLabel?: string
}) {
  return (
    <div className="px-1 py-2">
      <h1 className="text-3xl font-semibold tracking-tight">{title}</h1>
      <p className="mt-3 max-w-2xl text-sm text-muted-foreground">{message}</p>
      {actionHref && actionLabel ? (
        <p className="mt-3">
          <Link href={actionHref} className="text-sm underline">
            {actionLabel}
          </Link>
        </p>
      ) : null}
    </div>
  )
}

export async function DepartmentReportPage({
  department,
  searchParams,
}: {
  department: DepartmentId
  searchParams?: Promise<Record<string, string | string[] | undefined>>
}) {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()

  if (!user) {
    redirect("/login")
  }

  const config = DEPARTMENT_DASHBOARDS[department]
  const query = parseDepartmentDashboardQuery((await searchParams) ?? {})
  const canViewEvents = await userHasPermissionCode({
    supabase,
    userId: user.id,
    code: DEPARTMENT_DASHBOARD_EVENTS_VIEW_PERMISSION,
  })
  const dashboardQuery = canViewEvents
    ? query
    : {
        ...query,
        eventMonth: null,
        eventWeek: null,
        eventName: null,
        page: 1,
      }

  const report = await loadDepartmentReport({
    department,
    query: dashboardQuery,
    includeEvents: canViewEvents,
  })

  let body: ReactNode
  if (report.status === "ready" && report.freshness === "delayed") {
    body = (
      <ReportMessage
        title={config.title}
        message={report.notice ?? "This report is delayed."}
      />
    )
  } else if (report.status === "ready") {
    body = (
      <DepartmentDashboardView
        config={config}
        dashboard={report.dashboard}
        query={dashboardQuery}
        canViewEvents={canViewEvents}
        updatedLabel={report.updatedLabel}
        notice={report.notice}
        filterNote={report.filterNote}
        eventsUnavailable={report.eventsUnavailable}
      />
    )
  } else if (report.status === "unsupported") {
    body = (
      <ReportMessage
        title={config.title}
        message="Choose one of branch, organization, or month. The page does not store those filters together."
        actionHref={config.href}
        actionLabel="Show the report without those filters"
      />
    )
  } else if (report.status === "missing") {
    body = (
      <ReportMessage
        title={config.title}
        message="This report is not ready yet."
      />
    )
  } else {
    body = (
      <ReportMessage
        title={config.title}
        message="This report could not be loaded."
      />
    )
  }

  return (
    <SidebarProvider>
      <AppSidebar activePath="/reports" />
      <SidebarInset className="min-w-0 overflow-x-hidden">
        <header className="flex h-16 shrink-0 items-center gap-2 border-b px-4">
          <SidebarTrigger className="-ml-1" />
          <Separator
            orientation="vertical"
            className="mr-2 data-vertical:h-4 data-vertical:self-auto"
          />
          <Breadcrumb>
            <BreadcrumbList>
              <BreadcrumbItem>
                <BreadcrumbPage className="whitespace-nowrap truncate">
                  {config.title}
                </BreadcrumbPage>
              </BreadcrumbItem>
            </BreadcrumbList>
          </Breadcrumb>
        </header>
        <main className="min-h-screen bg-background text-foreground">
          <div className="mx-auto w-full max-w-[1900px] px-4 py-6 md:px-6">
            {body}
          </div>
        </main>
      </SidebarInset>
    </SidebarProvider>
  )
}
