import "server-only"

import { checked, type Part, type Ticket } from "@/lib/help-desk-data"
import { fallbackSuggestion, type HelpDeskCorrection } from "@/lib/help-desk-suggestions"
import { createSupabaseServerClient } from "@/lib/supabase/server"

export async function initialSuggestion(
  supabase: Awaited<ReturnType<typeof createSupabaseServerClient>>,
  part: Part,
  ticket: Ticket
) {
  const [partsResult, seedResult] = await Promise.all([
    supabase
      .from("helpdesk_ticket_parts")
      .select("id,ticket_id")
      .eq("department_code", part.department_code),
    supabase
      .from("helpdesk_ai_suggestions")
      .select("body")
      .eq("part_id", part.id)
      .is("created_by", null)
      .order("created_at")
      .limit(1),
  ])
  const departmentParts = checked(partsResult) ?? []
  const seed =
    checked(seedResult)?.[0]?.body ??
    `Hi ${ticket.requester_name.split(/\s+/)[0]}, thank you for contacting us. We will follow up shortly.`
  const correctionRows = departmentParts.length
    ? (checked(
        await supabase
          .from("helpdesk_ai_corrections")
          .select(
            "part_id,type,subject,requester_name,sent_text,author_name,created_at"
          )
          .in("part_id", departmentParts.map((p) => p.id))
          .order("created_at", { ascending: false })
          .limit(100)
      ) ?? [])
    : []
  const corrections: HelpDeskCorrection[] = correctionRows.map((row) => ({
    type: row.type,
    subject: row.subject,
    requesterName: row.requester_name,
    sentText: row.sent_text,
    authorName: row.author_name,
    ticketNumber:
      departmentParts.find((p) => p.id === row.part_id)?.ticket_id ?? 0,
    createdAt: row.created_at,
  }))
  return {
    corrections,
    suggestion: fallbackSuggestion({
      corrections,
      type: part.type,
      subject: part.subject,
      requesterName: ticket.requester_name,
      storedSuggestion: seed,
    }),
  }
}
