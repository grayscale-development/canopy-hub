"use server"

import { revalidatePath } from "next/cache"
import { redirect } from "next/navigation"
import { checked, helpDeskSession } from "@/lib/help-desk-data"
import { demoSwitchTarget } from "@/lib/help-desk-demo-switch"

export async function switchDemoAccount() {
  const { supabase, user } = await helpDeskSession()
  const account = demoSwitchTarget(
    user.email,
    process.env.HELP_DESK_DEMO_SWITCH === "1",
    process.env.NODE_ENV === "production" ||
      process.env.VERCEL_ENV === "production",
    process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""
  )
  if (!account) throw new Error("Demo account switching is unavailable")
  const password =
    process.env.HELP_DESK_DEMO_PASSWORD ||
    process.env.CANOPY_TEST_PASSWORD ||
    "canopy-test-password"
  const signOut = await supabase.auth.signOut()
  if (signOut.error) throw new Error("Could not sign out")
  const signIn = await supabase.auth.signInWithPassword({
    email: account.other,
    password,
  })
  if (signIn.error) redirect("/login?helpDeskSwitch=failed")
  revalidatePath("/", "layout")
  redirect("/help-desk")
}

export async function saveTicket(
  partId: string,
  ticketId: number,
  form: FormData
) {
  const { supabase } = await helpDeskSession()
  const status = String(form.get("status") ?? "")
  const priority = String(form.get("priority") ?? "")
  const type = String(form.get("type") ?? "").trim()
  const assignee = String(form.get("assignee") ?? "")
  if (
    !["open", "pending", "on_hold", "solved", "closed"].includes(status) ||
    !["low", "normal", "high", "urgent"].includes(priority) ||
    !type ||
    type.length > 100
  )
    throw new Error("Invalid ticket fields")
  const part = checked(
    await supabase
      .from("helpdesk_ticket_parts")
      .select("id,department_code")
      .eq("id", partId)
      .eq("ticket_id", ticketId)
      .maybeSingle()
  )
  if (!part) throw new Error("Ticket not found")
  let assigneeId: string | null = null
  let assigneeName: string | null = null
  if (assignee) {
    const match = checked(
      await supabase
        .from("helpdesk_department_members")
        .select("user_id,display_name")
        .eq("department_code", part.department_code)
        .eq("user_id", assignee)
        .maybeSingle()
    )
    if (!match?.display_name) throw new Error("Assignee is unavailable")
    assigneeId = match.user_id
    assigneeName = match.display_name
  }
  const result = await supabase
    .from("helpdesk_ticket_parts")
    .update({
      status,
      priority,
      type,
      assignee_id: assigneeId,
      assignee_name: assigneeName,
      updated_at: new Date().toISOString(),
    })
    .eq("id", partId)
    .eq("ticket_id", ticketId)
    .select("status,priority,type,assignee_id")
    .maybeSingle()
  const saved = checked(result)
  if (!saved) throw new Error("Ticket could not be saved")
  revalidatePath("/help-desk")
  revalidatePath(`/help-desk/${ticketId}`)
  return saved
}

export async function sendMessage(
  partId: string,
  ticketId: number,
  form: FormData
) {
  const { supabase, user } = await helpDeskSession()
  const body = String(form.get("body") ?? "").trim()
  const kind = String(form.get("kind") ?? "")
  if (
    !body ||
    body.length > 10000 ||
    !["public_reply", "internal_note"].includes(kind)
  )
    throw new Error("Enter a reply or note")
  const suggestionBody = String(form.get("suggestion_body") ?? "")
  let suggestion: string | null = null
  if (suggestionBody) {
    if (kind !== "public_reply" || suggestionBody.length > 10000 || !suggestionBody.trim())
      throw new Error("Invalid suggestion")
    const part = checked(
      await supabase.from("helpdesk_ticket_parts").select("id")
        .eq("id", partId).eq("ticket_id", ticketId).maybeSingle()
    )
    if (!part) throw new Error("Ticket not found")
    const saved = checked(
      await supabase.from("helpdesk_ai_suggestions")
        .insert({ part_id: partId, body: suggestionBody, created_by: user.id })
        .select("id").single()
    )
    if (!saved) throw new Error("Suggestion could not be saved")
    suggestion = saved.id
  }
  const learned = checked(
    await supabase.rpc("helpdesk_send_message", {
      p_part: partId,
      p_ticket: ticketId,
      p_kind: kind,
      p_body: body,
      p_suggestion: suggestion,
    })
  ) as boolean
  revalidatePath(`/help-desk/${ticketId}`)
  return { learned }
}
