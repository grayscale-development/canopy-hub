import Link from "next/link"
import { notFound } from "next/navigation"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import {
  checked,
  label,
  visibleTickets,
  type Message,
} from "@/lib/help-desk-data"
import { saveTicket } from "../actions"
import { Conversation } from "./conversation"

const selectClass = "h-10 w-full rounded-lg border bg-background px-2 text-sm"
export default async function TicketPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>
  searchParams: Promise<{ dept?: string }>
}) {
  const { id } = await params
  if (!/^\d+$/.test(id)) notFound()
  const { supabase, parts, tickets, members } = await visibleTickets()
  const ticket = tickets.find((row) => row.id === Number(id))
  const ticketParts = parts.filter((row) => row.ticket_id === Number(id))
  if (!ticket || !ticketParts.length) notFound()
  const dept = (await searchParams).dept
  const part =
    ticketParts.find((row) => row.department_code === dept) ?? ticketParts[0]
  const messages = checked(
    await supabase
      .from("helpdesk_messages")
      .select("*")
      .eq("part_id", part.id)
      .order("created_at")
      .order("id")
  ) as Message[]
  const agents = new Map(
    members
      .filter(
        (member) =>
          member.department_code === part.department_code && member.display_name
      )
      .map((member) => [member.user_id, member.display_name])
  )
  return (
    <div
      data-milo-clearance
      data-help-desk-ticket
      className="mx-auto w-full max-w-6xl p-4 md:p-6"
    >
      <Link
        href="/help-desk"
        className="text-sm text-muted-foreground hover:underline"
      >
        ← All tickets
      </Link>
      <div className="mt-4 grid gap-6 lg:grid-cols-[minmax(0,1fr)_256px]">
        <div className="min-w-0">
          <h1 className="text-2xl font-semibold tracking-tight">
            {part.subject}
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">#{ticket.id}</p>
          {ticketParts.length > 1 && (
            <nav className="mt-4 flex gap-2" aria-label="Ticket departments">
              {ticketParts.map((item) => (
                <Link
                  key={item.id}
                  href={`?dept=${item.department_code}`}
                  className={`rounded-md px-3 py-1 text-sm ${item.id === part.id ? "bg-muted font-medium" : "hover:bg-muted"}`}
                >
                  {label(item.department_code)}
                </Link>
              ))}
            </nav>
          )}
          <Conversation key={part.id} partId={part.id} ticketId={ticket.id}>
            <div className="mt-5 space-y-3">
              {messages.map((message) => (
                <article
                  key={message.id}
                  className={`rounded-lg border p-4 text-sm ${message.kind === "internal_note" ? "border-amber-300 bg-amber-50 text-amber-950 dark:bg-amber-950 dark:text-amber-50" : "bg-background"}`}
                >
                  <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div>
                      {message.kind === "internal_note" && (
                        <span className="mr-2 rounded bg-amber-100 px-2 py-1 text-amber-950">
                          {label(part.department_code)} note
                        </span>
                      )}
                      {message.kind === "phone_log" && (
                        <span className="mr-2 rounded bg-muted px-2 py-1">
                          Phone log
                        </span>
                      )}
                      {message.kind === "system_event" && (
                        <span className="mr-2 rounded bg-muted px-2 py-1">
                          System event
                        </span>
                      )}
                      <strong>{message.author_name}</strong>
                    </div>
                    <time className="text-muted-foreground">
                      {new Date(message.created_at).toLocaleString("en-US", {
                        dateStyle: "medium",
                        timeStyle: "short",
                        timeZone: "America/Denver",
                      })}
                    </time>
                  </div>
                  <p className="mt-3 leading-6 whitespace-pre-wrap">
                    {message.body}
                  </p>
                </article>
              ))}
            </div>
          </Conversation>
        </div>
        <aside className="h-fit rounded-lg border bg-background p-4">
          <h2 className="font-medium">Ticket</h2>
          <form
            action={saveTicket.bind(null, part.id, ticket.id)}
            className="mt-4 space-y-3 text-sm"
          >
            <div>
              <label
                htmlFor="ticket-status"
                className="block text-muted-foreground"
              >
                Status
              </label>
              <select
                id="ticket-status"
                name="status"
                defaultValue={part.status}
                className={`${selectClass} mt-1 text-foreground`}
              >
                {["open", "pending", "on_hold", "solved", "closed"].map(
                  (value) => (
                    <option key={value} value={value}>
                      {label(value)}
                    </option>
                  )
                )}
              </select>
            </div>
            <div>
              <label
                htmlFor="ticket-priority"
                className="block text-muted-foreground"
              >
                Priority
              </label>
              <select
                id="ticket-priority"
                name="priority"
                defaultValue={part.priority}
                className={`${selectClass} mt-1 text-foreground`}
              >
                {["low", "normal", "high", "urgent"].map((value) => (
                  <option key={value} value={value}>
                    {label(value)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="ticket-assignee"
                className="block text-muted-foreground"
              >
                Assignee
              </label>
              <select
                id="ticket-assignee"
                name="assignee"
                defaultValue={part.assignee_id ?? ""}
                className={`${selectClass} mt-1 text-foreground`}
              >
                <option value="">Unassigned</option>
                {[...agents].map(([id, name]) => (
                  <option key={id} value={id}>
                    {name}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label
                htmlFor="ticket-type"
                className="block text-muted-foreground"
              >
                Type
              </label>
              <Input
                id="ticket-type"
                name="type"
                defaultValue={part.type}
                maxLength={100}
                required
                className="mt-1 text-foreground"
              />
            </div>
            <Button type="submit" size="sm">
              Save ticket
            </Button>
          </form>
          <dl className="mt-5 space-y-3 text-sm">
            {[
              ["Requester", ticket.requester_name],
              ["Email", ticket.requester_email],
              ["Source", label(ticket.source)],
              ["Department", label(part.department_code)],
              [
                "First reply",
                part.first_reply_at
                  ? new Date(part.first_reply_at).toLocaleString("en-US", {
                      dateStyle: "medium",
                      timeStyle: "short",
                      timeZone: "America/Denver",
                    })
                  : "Waiting for reply",
              ],
            ].map(([name, value]) => (
              <div key={name}>
                <dt className="text-xs text-muted-foreground">{name}</dt>
                <dd className="mt-1 break-words">{value}</dd>
              </div>
            ))}
          </dl>
        </aside>
      </div>
    </div>
  )
}
