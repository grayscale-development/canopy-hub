// Live, local PostgREST check using two real Auth sessions; prints no credentials.
import assert from "node:assert/strict"
import { createClient } from "@supabase/supabase-js"

const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""
if (!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(url))
  throw new Error("Local Supabase required")
const key = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ""
const password = process.env.CANOPY_TEST_PASSWORD ?? "canopy-test-password"
async function signIn(email) {
  const client = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  })
  const result = await client.auth.signInWithPassword({ email, password })
  if (result.error) throw new Error("Local demo sign-in failed")
  return client
}
const [hr, it] = await Promise.all([
  signIn("andrew.bird@canopy.test"),
  signIn("theo.nash@canopy.test"),
])
for (const [name, client, expected] of [
  ["Andrew", hr, [1001, 1002, 1003, 1004, 1008, 1010, 1011, 1012]],
  ["Theo", it, [1003, 1005, 1006, 1007, 1009]],
]) {
  const result = await client.from("helpdesk_tickets").select("id").order("id")
  if (result.error) throw new Error("Local ticket query failed")
  const numbers = result.data.map((ticket) => ticket.id)
  console.log(`${name}: ${numbers.join(", ")}`)
  assert.deepEqual(numbers, expected)
}
const hrPart = "d0000000-0000-4000-8000-000000010031"
const hrParts = await hr
  .from("helpdesk_ticket_parts")
  .select("id,ticket_id")
  .eq("department_code", "hr")
  .order("ticket_id")
if (hrParts.error) throw new Error("Local HR parts query failed")
assert.deepEqual(
  hrParts.data.map((part) => part.ticket_id),
  [1001, 1002, 1003, 1008, 1011]
)
const hrPartIds = hrParts.data.map((part) => part.id)
const [
  privateTickets,
  privateParts,
  privateMessages,
  sharedParts,
  hrMessages,
  privateSuggestions,
  privateCorrections,
  deniedRpc,
] = await Promise.all([
  it.from("helpdesk_tickets").select("id").eq("id", 1001),
  it.from("helpdesk_ticket_parts").select("id").eq("department_code", "hr"),
  it.from("helpdesk_messages").select("id").in("part_id", hrPartIds),
  it
    .from("helpdesk_ticket_parts")
    .select("department_code")
    .eq("ticket_id", 1003),
  hr
    .from("helpdesk_messages")
    .select("kind")
    .eq("part_id", hrPart)
    .eq("kind", "internal_note"),
  it.from("helpdesk_ai_suggestions").select("id").in("part_id", hrPartIds),
  it.from("helpdesk_ai_corrections").select("id").in("part_id", hrPartIds),
  it.rpc("helpdesk_send_message", {
    p_part: hrPart,
    p_ticket: 1003,
    p_kind: "internal_note",
    p_body: "Denied privacy probe",
  }),
])
for (const result of [
  privateTickets,
  privateParts,
  privateMessages,
  sharedParts,
  hrMessages,
  privateSuggestions,
  privateCorrections,
])
  if (result.error) throw new Error("Local privacy query failed")
assert.deepEqual(privateTickets.data, [])
assert.deepEqual(privateParts.data, [])
assert.deepEqual(privateMessages.data, [])
assert.deepEqual(sharedParts.data, [{ department_code: "it" }])
assert.ok(hrMessages.data.length > 0)
assert.deepEqual(privateSuggestions.data, [])
assert.deepEqual(privateCorrections.data, [])
assert.equal(deniedRpc.error?.message, "Ticket not found")

// Create one temporary HR correction so an empty IT result is a meaningful RLS test.
const privatePart = "d0000000-0000-4000-8000-000000010011"
const [suggestion, message, user] = await Promise.all([
  hr
    .from("helpdesk_ai_suggestions")
    .select("id")
    .eq("part_id", privatePart)
    .limit(1)
    .single(),
  hr
    .from("helpdesk_messages")
    .select("id")
    .eq("part_id", privatePart)
    .limit(1)
    .single(),
  hr.auth.getUser(),
])
if (suggestion.error || message.error || user.error)
  throw new Error("Privacy probe setup failed")
const admin = createClient(url, process.env.SUPABASE_SERVICE_ROLE_KEY ?? "", {
  auth: { persistSession: false, autoRefreshToken: false },
})
const probeId = crypto.randomUUID()
try {
  const inserted = await hr.from("helpdesk_ai_corrections").insert({
    id: probeId,
    part_id: privatePart,
    suggestion_id: suggestion.data.id,
    message_id: message.data.id,
    type: "privacy probe",
    subject: "privacy probe",
    requester_name: "privacy probe",
    suggestion_text: "privacy probe",
    sent_text: "privacy probe",
    author_id: user.data.user.id,
    author_name: "privacy probe",
  })
  if (inserted.error) throw new Error("Privacy probe insert failed")
  const [visibleToHr, visibleToIt] = await Promise.all([
    hr.from("helpdesk_ai_corrections").select("id").eq("id", probeId),
    it.from("helpdesk_ai_corrections").select("id").eq("id", probeId),
  ])
  if (visibleToHr.error || visibleToIt.error)
    throw new Error("Privacy probe query failed")
  assert.equal(visibleToHr.data.length, 1)
  assert.deepEqual(visibleToIt.data, [])
} finally {
  const removed = await admin
    .from("helpdesk_ai_corrections")
    .delete()
    .eq("id", probeId)
  if (removed.error) throw new Error("Privacy probe cleanup failed")
}
