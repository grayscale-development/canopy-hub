import "server-only"

import { notFound, redirect } from "next/navigation"
import { userHasPermissionCode } from "@/lib/permissions"
import { createSupabaseServerClient } from "@/lib/supabase/server"

export type Part = {
  id: string
  ticket_id: number
  department_code: string
  subject: string
  type: string
  status: string
  priority: string
  assignee_id: string | null
  assignee_name: string | null
  first_reply_at: string | null
  updated_at: string
}
export type Ticket = {
  id: number
  requester_name: string
  requester_email: string
  source: string
  created_at: string
}
export type Message = {
  id: string
  part_id: string
  kind: string
  body: string
  author_name: string
  created_at: string
}

export async function helpDeskSession() {
  const supabase = await createSupabaseServerClient()
  const {
    data: { user },
  } = await supabase.auth.getUser()
  if (!user) redirect("/login")
  if (
    !(await userHasPermissionCode({
      supabase,
      userId: user.id,
      code: "helpdesk.beta",
    }))
  )
    notFound()
  return { supabase, user }
}

export function checked<T>(result: {
  data: T
  error: { message: string } | null
}): T {
  if (result.error) throw new Error(result.error.message)
  return result.data
}

export async function visibleTickets() {
  const session = await helpDeskSession()
  const [partsResult, ticketsResult, departmentsResult, membersResult] =
    await Promise.all([
      session.supabase
        .from("helpdesk_ticket_parts")
        .select("*")
        .order("ticket_id"),
      session.supabase
        .from("helpdesk_tickets")
        .select("*")
        .order("id", { ascending: false }),
      session.supabase
        .from("helpdesk_departments")
        .select("code,name")
        .order("name"),
      session.supabase
        .from("helpdesk_department_members")
        .select("user_id,department_code,display_name")
        .order("display_name"),
    ])
  return {
    ...session,
    parts: checked(partsResult) as Part[],
    tickets: checked(ticketsResult) as Ticket[],
    departments: checked(departmentsResult) as { code: string; name: string }[],
    members: checked(membersResult) as {
      user_id: string
      department_code: string
      display_name: string
    }[],
  }
}

export function label(value: string) {
  return value === "hr" || value === "it" || value === "api"
    ? value.toUpperCase()
    : value.replaceAll("_", " ").replace(/\b\w/g, (c) => c.toUpperCase())
}
