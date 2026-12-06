import { createClient, type SupabaseClient } from "@supabase/supabase-js"

export const HELP_DESK_USERS = [
  {
    email: "andrew.bird@canopy.test",
    name: "Andrew Bird",
    departments: ["hr", "finance"],
    lead: true,
  },
  {
    email: "theo.nash@canopy.test",
    name: "Theo Nash",
    departments: ["it"],
    lead: false,
  },
  {
    email: "maya.hart@canopy.test",
    name: "Maya Hart",
    departments: ["hr"],
    lead: false,
  },
  {
    email: "quinn.patel@canopy.test",
    name: "Quinn Patel",
    departments: ["finance"],
    lead: false,
  },
] as const

export function isLocalHelpDeskUrl(url: string) {
  return /^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(url)
}

/** Routine seeding leaves an existing rehearsal intact. */
export async function seedHelpDeskFixtures(
  url: string,
  serviceRoleKey: string
) {
  if (!isLocalHelpDeskUrl(url))
    throw new Error("Help Desk fixtures require local Supabase")
  const supabase = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const result = await supabase
    .from("helpdesk_tickets")
    .select("id", { count: "exact", head: true })
    .in(
      "id",
      tickets.map((ticket) => ticket.id)
    )
  checked(result.error)
  if (result.count === tickets.length) return
  if (result.count !== 0)
    throw new Error(
      "Incomplete Help Desk fixtures; run the demo reset explicitly"
    )
  await resetHelpDeskFixtures(url, serviceRoleKey)
}

const tickets = [
  { id: 1001, name: "Jordan Hale", source: "email" },
  { id: 1002, name: "Riley Chen", source: "email" },
  { id: 1003, name: "Sam Ortiz", source: "email" },
  { id: 1004, name: "Avery Kim", source: "email" },
  { id: 1005, name: "Casey Brooks", source: "phone" },
  { id: 1006, name: "Morgan Ellis", source: "api" },
  { id: 1007, name: "Priya Shah", source: "email" },
  { id: 1008, name: "Sam Ortiz", source: "email" },
  { id: 1009, name: "Casey Brooks", source: "email" },
  { id: 1010, name: "Northwind Advisors", source: "email" },
  { id: 1011, name: "Taylor Reed", source: "email" },
  { id: 1012, name: "Jamie Lee", source: "email" },
] as const

const parts = [
  {
    ticket: 1001,
    department: "hr",
    subject: "Wage garnishment packet — Jordan Hale",
    type: "Garnishment",
    priority: "high",
    assignee: "Maya Hart",
  },
  {
    ticket: 1002,
    department: "hr",
    subject: "Wage garnishment packet — Riley Chen",
    type: "Garnishment",
    priority: "normal",
    assignee: "Maya Hart",
  },
  {
    ticket: 1003,
    department: "hr",
    subject: "Benefits enrollment — Sam Ortiz",
    type: "Benefits",
    priority: "normal",
    assignee: "Maya Hart",
  },
  {
    ticket: 1003,
    department: "it",
    subject: "Laptop access — Sam Ortiz",
    type: "Access",
    priority: "normal",
    assignee: "Theo Nash",
  },
  {
    ticket: 1004,
    department: "finance",
    subject: "Payoff wire instructions — Avery Kim",
    type: "Payoff",
    priority: "urgent",
    assignee: "Andrew Bird",
  },
  {
    ticket: 1005,
    department: "it",
    subject: "LOS password reset",
    type: "Access",
    priority: "high",
    assignee: "Theo Nash",
  },
  {
    ticket: 1006,
    department: "it",
    subject: "LOS user provision",
    type: "Access",
    priority: "normal",
    assignee: "Theo Nash",
  },
  {
    ticket: 1007,
    department: "it",
    subject: "New hire laptop setup — Priya Shah",
    type: "Equipment",
    priority: "normal",
    assignee: null,
  },
  {
    ticket: 1008,
    department: "hr",
    subject: "Waiting on carrier confirmation — benefits",
    type: "Benefits",
    priority: "normal",
    assignee: null,
    status: "pending",
  },
  {
    ticket: 1009,
    department: "it",
    subject: "VPN access waiting on vendor",
    type: "Access",
    priority: "high",
    assignee: "Theo Nash",
    status: "on_hold",
  },
  {
    ticket: 1010,
    department: "finance",
    subject: "W-9 received — Northwind Advisors",
    type: "Vendor",
    priority: "low",
    assignee: "Quinn Patel",
    status: "solved",
  },
  {
    ticket: 1011,
    department: "hr",
    subject: "Offboarding checklist — Taylor Reed",
    type: "Offboarding",
    priority: "normal",
    assignee: "Maya Hart",
    status: "closed",
  },
  {
    ticket: 1012,
    department: "finance",
    subject: "Invoice review on hold — Jamie Lee",
    type: "Invoice",
    priority: "normal",
    assignee: "Quinn Patel",
    status: "on_hold",
  },
] as const

function partId(ticket: number, department: string) {
  const suffix = ticket * 10 + ({ hr: 1, it: 2, finance: 3 }[department] ?? 0)
  return `d0000000-0000-4000-8000-${String(suffix).padStart(12, "0")}`
}

function checked(error: { message: string } | null) {
  if (error) throw new Error(error.message)
}

async function ensureUsers(supabase: SupabaseClient) {
  const listed = await supabase.auth.admin.listUsers({ page: 1, perPage: 1000 })
  checked(listed.error)
  const ids = new Map<string, string>()
  const permissions = await supabase
    .from("permissions")
    .select("id,code")
    .in("code", [
      "helpdesk.beta",
      "helpdesk.agent",
      "helpdesk.lead",
      "settings.access",
    ])
  checked(permissions.error)
  if (permissions.data?.length !== 4)
    throw new Error("Help Desk and Settings permissions are required")
  for (const fixture of HELP_DESK_USERS) {
    const existing = listed.data.users.find(
      (user) => user.email?.toLowerCase() === fixture.email
    )
    const payload = {
      email: fixture.email,
      password: process.env.CANOPY_TEST_PASSWORD ?? "canopy-test-password",
      email_confirm: true,
      user_metadata: { full_name: fixture.name, name: fixture.name },
    }
    const result = existing
      ? await supabase.auth.admin.updateUserById(existing.id, payload)
      : await supabase.auth.admin.createUser(payload)
    checked(result.error)
    if (!result.data.user) throw new Error("Demo user could not be created")
    const id = result.data.user.id
    ids.set(fixture.name, id)
    checked(
      (
        await supabase
          .from("user_permissions")
          .delete()
          .eq("user_id", id)
          .in(
            "permission_id",
            permissions.data.map((permission) => permission.id)
          )
      ).error
    )
    const grants = permissions.data.filter((permission) => {
      if (permission.code === "helpdesk.lead") return fixture.lead
      if (permission.code === "settings.access")
        return (
          fixture.email === "andrew.bird@canopy.test" ||
          fixture.email === "theo.nash@canopy.test"
        )
      return true
    })
    checked(
      (
        await supabase.from("user_permissions").upsert(
          grants.map((permission) => ({
            user_id: id,
            permission_id: permission.id,
          })),
          { onConflict: "user_id,permission_id" }
        )
      ).error
    )
    checked(
      (
        await supabase
          .from("helpdesk_department_members")
          .delete()
          .eq("user_id", id)
      ).error
    )
    checked(
      (
        await supabase.from("helpdesk_department_members").upsert(
          fixture.departments.map((department_code) => ({
            user_id: id,
            department_code,
            display_name: fixture.name,
          })),
          { onConflict: "user_id,department_code" }
        )
      ).error
    )
  }
  return ids
}

/** Replaces only the numbered demo tickets; the caller must check its target. */
export async function resetHelpDeskFixtures(
  url: string,
  serviceRoleKey: string
) {
  if (!isLocalHelpDeskUrl(url))
    throw new Error("Help Desk fixtures require local Supabase")
  const supabase = createClient(url, serviceRoleKey, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const users = await ensureUsers(supabase)
  checked(
    (
      await supabase
        .from("helpdesk_tickets")
        .delete()
        .in(
          "id",
          tickets.map((ticket) => ticket.id)
        )
    ).error
  )
  checked(
    (
      await supabase.from("helpdesk_tickets").insert(
        tickets.map((ticket) => ({
          id: ticket.id,
          requester_name: ticket.name,
          requester_email: `${ticket.name.toLowerCase().replace(/[^a-z]+/g, ".")}@example.test`,
          source: ticket.source,
          created_at: "2026-11-24T15:00:00Z",
        }))
      )
    ).error
  )
  checked(
    (
      await supabase.from("helpdesk_ticket_parts").insert(
        parts.map((part) => ({
          id: partId(part.ticket, part.department),
          ticket_id: part.ticket,
          department_code: part.department,
          subject: part.subject,
          type: part.type,
          status: "status" in part ? part.status : "open",
          priority: part.priority,
          assignee_id: part.assignee ? users.get(part.assignee) : null,
          assignee_name: part.assignee,
        }))
      )
    ).error
  )
  const rows = [
    {
      ticket: 1001,
      dept: "hr",
      kind: "public_reply",
      author: "Jordan Hale",
      body: "Hi HR, I received a wage garnishment order today. What do I send back, and where should I send it?",
    },
    {
      ticket: 1001,
      dept: "hr",
      kind: "internal_note",
      author: "Maya Hart",
      body: "Payroll confirmed this is the first order for Jordan. Keep the packet on the HR drive.",
    },
    {
      ticket: 1002,
      dept: "hr",
      kind: "public_reply",
      author: "Riley Chen",
      body: "Hello, I received a garnishment packet. Where should I upload it?",
    },
    {
      ticket: 1003,
      dept: "hr",
      kind: "public_reply",
      author: "Sam Ortiz",
      body: "Could HR help me with benefits enrollment?",
    },
    {
      ticket: 1003,
      dept: "hr",
      kind: "internal_note",
      author: "Maya Hart",
      body: "HR only: Sam has a private benefits question. Follow up with the carrier.",
    },
    {
      ticket: 1003,
      dept: "it",
      kind: "public_reply",
      author: "Sam Ortiz",
      body: "I also need laptop access for my first day. Can IT help?",
    },
    {
      ticket: 1003,
      dept: "it",
      kind: "internal_note",
      author: "Theo Nash",
      body: "Laptop is being prepared for pickup.",
    },
    {
      ticket: 1004,
      dept: "finance",
      kind: "public_reply",
      author: "Avery Kim",
      body: "Could you provide the current payoff wire instructions? Thank you.",
    },
    {
      ticket: 1005,
      dept: "it",
      kind: "phone_log",
      author: "Theo Nash",
      body: "Casey called for help resetting an LOS password.",
    },
    {
      ticket: 1006,
      dept: "it",
      kind: "system_event",
      author: "Help Desk",
      body: "An access request was received through the API.",
    },
    {
      ticket: 1007,
      dept: "it",
      kind: "public_reply",
      author: "Priya Shah",
      body: "Please arrange my laptop before my start date next week.",
    },
    {
      ticket: 1008,
      dept: "hr",
      kind: "public_reply",
      author: "Maya Hart",
      body: "We have asked the carrier to confirm enrollment and will follow up.",
    },
    {
      ticket: 1009,
      dept: "it",
      kind: "public_reply",
      author: "Theo Nash",
      body: "The vendor is checking the VPN connection.",
    },
    {
      ticket: 1010,
      dept: "finance",
      kind: "public_reply",
      author: "Quinn Patel",
      body: "Thank you. We received the W-9 and completed the vendor record.",
    },
    {
      ticket: 1011,
      dept: "hr",
      kind: "system_event",
      author: "Help Desk",
      body: "The offboarding checklist is complete.",
    },
    {
      ticket: 1012,
      dept: "finance",
      kind: "public_reply",
      author: "Quinn Patel",
      body: "We are waiting for the vendor to clarify the invoice.",
    },
  ]
  checked(
    (
      await supabase.from("helpdesk_messages").insert(
        rows.map((row, index) => ({
          part_id: partId(row.ticket, row.dept),
          kind: row.kind,
          body: row.body,
          author_id: users.get(row.author) ?? null,
          author_name: row.author,
          created_at: new Date(
            Date.UTC(2026, 10, 24, 15, index * 3)
          ).toISOString(),
        }))
      )
    ).error
  )
  const suggestion =
    "Please send the completed garnishment packet to payroll so we can process the order."
  checked(
    (
      await supabase.from("helpdesk_ai_suggestions").insert(
        [1001, 1002].map((ticket) => ({
          part_id: partId(ticket, "hr"),
          body: suggestion,
        })).concat({
          part_id: partId(1003, "it"),
          body: "Hi Sam, IT is preparing your laptop for pickup and will follow up with access details.",
        })
      )
    ).error
  )
}
