import Link from "next/link"
import { label, visibleTickets, type Part } from "@/lib/help-desk-data"

const views = [
  ["all", "All"],
  ["unassigned", "Unassigned"],
  ["my_open", "My Open"],
  ["open", "Open"],
  ["pending", "Pending"],
  ["on_hold", "On Hold"],
  ["solved", "Solved"],
  ["closed", "Closed"],
] as const
function inView(part: Part, view: string, userId: string) {
  if (view === "unassigned") return !part.assignee_id
  if (view === "my_open")
    return part.assignee_id === userId && part.status === "open"
  return view === "all" || part.status === view
}
function initials(name: string) {
  return name
    .split(/\s+/)
    .map((word) => word[0])
    .join("")
    .slice(0, 2)
    .toUpperCase()
}

export default async function HelpDeskPage({
  searchParams,
}: {
  searchParams: Promise<{ view?: string; dept?: string }>
}) {
  const { user, parts, tickets, departments } = await visibleTickets()
  const params = await searchParams
  const view = views.some(([value]) => value === params.view)
    ? params.view!
    : "all"
  const dept = departments.some((d) => d.code === params.dept)
    ? params.dept!
    : "all"
  const groups = tickets
    .map((ticket) => ({
      ticket,
      parts: parts.filter((part) => part.ticket_id === ticket.id),
    }))
    .filter((row) => row.parts.length)
  const visible = groups
    .map((row) => ({
      ...row,
      matching: row.parts.filter(
        (part) =>
          (dept === "all" || part.department_code === dept) &&
          inView(part, view, user.id)
      ),
    }))
    .filter((row) => row.matching.length)
  const href = (nextView: string, nextDept: string) =>
    `/help-desk?view=${encodeURIComponent(nextView)}&dept=${encodeURIComponent(nextDept)}`
  return (
    <div data-milo-clearance className="flex flex-1 flex-col md:flex-row">
      <nav
        aria-label="Help Desk filters"
        className="w-full shrink-0 border-b bg-background p-3 md:w-56 md:border-r md:border-b-0"
      >
        <p className="px-2 py-2 text-xs font-medium text-muted-foreground uppercase">
          Tickets
        </p>
        {views.map(([value, title], index) => (
          <Link
            key={value}
            href={href(value, dept)}
            aria-current={view === value ? "page" : undefined}
            className={`flex items-center justify-between rounded-md px-2 py-2 text-sm ${index === 3 ? "mt-2 border-t pt-3" : ""} ${view === value ? "bg-muted font-medium" : "text-muted-foreground hover:bg-muted/60"}`}
          >
            <span>{title}</span>
            <span>
              {
                groups.filter((row) =>
                  row.parts.some(
                    (part) =>
                      (dept === "all" || part.department_code === dept) &&
                      inView(part, value, user.id)
                  )
                ).length
              }
            </span>
          </Link>
        ))}
        <p className="mt-3 border-t px-2 pt-4 pb-2 text-xs font-medium text-muted-foreground uppercase">
          Teams
        </p>
        {[{ code: "all", name: "All teams" }, ...departments].map((team) => (
          <Link
            key={team.code}
            href={href(view, team.code)}
            aria-current={dept === team.code ? "page" : undefined}
            className={`flex justify-between rounded-md px-2 py-2 text-sm ${dept === team.code ? "bg-muted font-medium" : "text-muted-foreground hover:bg-muted/60"}`}
          >
            <span>{team.name}</span>
            <span>
              {
                groups.filter((row) =>
                  row.parts.some(
                    (part) =>
                      (team.code === "all" ||
                        part.department_code === team.code) &&
                      inView(part, view, user.id)
                  )
                ).length
              }
            </span>
          </Link>
        ))}
      </nav>
      <div className="min-w-0 flex-1 p-4 md:p-6">
        <h1 className="text-3xl font-semibold tracking-tight">Help Desk</h1>
        <p className="mt-1 text-sm text-muted-foreground">
          Tickets in your departments
        </p>
        <div className="mt-6 overflow-x-auto rounded-lg border bg-background">
          <table className="w-full min-w-[780px] text-left text-sm">
            <thead>
              <tr className="border-b">
                <th className="p-4 font-medium">Subject</th>
                <th className="p-4 font-medium">Raised by</th>
                <th className="p-4 font-medium">Status</th>
                <th className="p-4 font-medium">Priority</th>
                <th className="p-4 font-medium">Team</th>
                <th className="p-4 font-medium">Assignee</th>
              </tr>
            </thead>
            <tbody>
              {visible.map(({ ticket, matching }) => {
                const part = matching[0]
                return (
                  <tr
                    key={ticket.id}
                    className="border-b last:border-0 hover:bg-muted/30"
                  >
                    <td className="p-4">
                      <Link
                        className="font-medium hover:underline"
                        href={`/help-desk/${ticket.id}${dept !== "all" ? `?dept=${dept}` : ""}`}
                      >
                        {part.subject}
                      </Link>{" "}
                      <span className="text-xs text-muted-foreground">
                        #{ticket.id}
                      </span>{" "}
                      <span className="rounded bg-muted px-1.5 py-0.5 text-xs">
                        {label(ticket.source)}
                      </span>
                    </td>
                    <td className="p-4 text-muted-foreground">
                      {ticket.requester_name}
                    </td>
                    <td className="p-4">
                      <span className="rounded-full bg-muted px-2 py-1 text-xs">
                        {label(part.status)}
                      </span>
                    </td>
                    <td className="p-4">
                      <span className="rounded-full bg-muted px-2 py-1 text-xs">
                        {label(part.priority)}
                      </span>
                    </td>
                    <td className="p-4 text-muted-foreground">
                      {matching.map((p) => label(p.department_code)).join(", ")}
                    </td>
                    <td className="p-4 text-muted-foreground">
                      {part.assignee_name ? (
                        <>
                          <span className="mr-2 rounded-full border bg-muted px-1.5 py-1 text-xs">
                            {initials(part.assignee_name)}
                          </span>
                          {part.assignee_name}
                        </>
                      ) : (
                        "Unassigned"
                      )}
                    </td>
                  </tr>
                )
              })}
            </tbody>
          </table>
          {!visible.length && (
            <p className="p-6 text-sm text-muted-foreground">
              No tickets in this view.
            </p>
          )}
        </div>
      </div>
    </div>
  )
}
