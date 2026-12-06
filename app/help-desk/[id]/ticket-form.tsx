"use client"

import { useState } from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import type { Part } from "@/lib/help-desk-data"
import { saveTicket } from "../actions"

const selectClass = "h-10 w-full rounded-lg border bg-background px-2 text-sm"
const label = (value: string) =>
  value.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase())

export function TicketForm({
  part,
  ticketId,
  agents,
}: {
  part: Part
  ticketId: number
  agents: [string, string][]
}) {
  const [fields, setFields] = useState({
    status: part.status,
    priority: part.priority,
    assignee: part.assignee_id ?? "",
    type: part.type,
  })
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState("")
  const [error, setError] = useState("")

  function change(field: keyof typeof fields, value: string) {
    setFields((current) => ({ ...current, [field]: value }))
    setNotice("")
    setError("")
  }

  async function submit(form: FormData) {
    setPending(true)
    setNotice("")
    setError("")
    try {
      const saved = await saveTicket(part.id, ticketId, form)
      setFields({
        status: saved.status,
        priority: saved.priority,
        type: saved.type,
        assignee: saved.assignee_id ?? "",
      })
      setNotice("Saved")
    } catch {
      setError("Could not save ticket. Please try again.")
    } finally {
      setPending(false)
    }
  }

  return (
    <form action={submit} className="mt-4 space-y-3 text-sm">
      <div>
        <label htmlFor="ticket-status" className="block text-muted-foreground">Status</label>
        <select id="ticket-status" name="status" value={fields.status} disabled={pending}
          onChange={(event) => change("status", event.target.value)}
          className={`${selectClass} mt-1 text-foreground`}>
          {["open", "pending", "on_hold", "solved", "closed"].map((value) => (
            <option key={value} value={value}>{label(value)}</option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="ticket-priority" className="block text-muted-foreground">Priority</label>
        <select id="ticket-priority" name="priority" value={fields.priority} disabled={pending}
          onChange={(event) => change("priority", event.target.value)}
          className={`${selectClass} mt-1 text-foreground`}>
          {["low", "normal", "high", "urgent"].map((value) => (
            <option key={value} value={value}>{label(value)}</option>
          ))}
        </select>
      </div>
      <div>
        <label htmlFor="ticket-assignee" className="block text-muted-foreground">Assignee</label>
        <select id="ticket-assignee" name="assignee" value={fields.assignee} disabled={pending}
          onChange={(event) => change("assignee", event.target.value)}
          className={`${selectClass} mt-1 text-foreground`}>
          <option value="">Unassigned</option>
          {agents.map(([id, name]) => <option key={id} value={id}>{name}</option>)}
        </select>
      </div>
      <div>
        <label htmlFor="ticket-type" className="block text-muted-foreground">Type</label>
        <Input id="ticket-type" name="type" value={fields.type} maxLength={100} required disabled={pending}
          onChange={(event) => change("type", event.target.value)} className="mt-1 text-foreground" />
      </div>
      <div className="flex items-center gap-3">
        <Button type="submit" size="sm" disabled={pending}>
          {pending ? "Saving…" : "Save ticket"}
        </Button>
        <span role="status" className="text-muted-foreground">{notice}</span>
      </div>
      {error && <p role="alert" className="text-destructive">{error}</p>}
    </form>
  )
}
