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
const hrPart = "d0000000-0000-4000-8000-000000010031"
const [privateTickets, privateParts, privateMessages, sharedParts, hrMessages] =
  await Promise.all([
    it.from("helpdesk_tickets").select("id").eq("id", 1001),
    it.from("helpdesk_ticket_parts").select("id").eq("department_code", "hr"),
    it.from("helpdesk_messages").select("id").eq("part_id", hrPart),
    it
      .from("helpdesk_ticket_parts")
      .select("department_code")
      .eq("ticket_id", 1003),
    hr
      .from("helpdesk_messages")
      .select("kind")
      .eq("part_id", hrPart)
      .eq("kind", "internal_note"),
  ])
for (const result of [
  privateTickets,
  privateParts,
  privateMessages,
  sharedParts,
  hrMessages,
])
  if (result.error) throw new Error("Local privacy query failed")
assert.deepEqual(privateTickets.data, [])
assert.deepEqual(privateParts.data, [])
assert.deepEqual(privateMessages.data, [])
assert.deepEqual(sharedParts.data, [{ department_code: "it" }])
assert.ok(hrMessages.data.length > 0)
console.log("Local PostgREST privacy smoke passed for HR and IT sessions.")
