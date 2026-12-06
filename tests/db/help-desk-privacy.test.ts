import fs from "node:fs"

import { createClient, type SupabaseClient } from "@supabase/supabase-js"
import { beforeAll, describe, expect, it } from "vitest"

const dbDescribe =
  process.env.CANOPY_DB_TESTS === "1" ? describe : describe.skip
const privatePart = "d0000000-0000-4000-8000-000000010011"
const sharedHrPart = "d0000000-0000-4000-8000-000000010031"

dbDescribe("Help Desk privacy through user sessions", () => {
  let hr: SupabaseClient
  let itAgent: SupabaseClient

  beforeAll(async () => {
    for (const line of (fs.existsSync(".env.test.local")
      ? fs.readFileSync(".env.test.local", "utf8")
      : ""
    ).split(/\r?\n/)) {
      const match = /^([A-Z0-9_]+)=(.*)$/.exec(line)
      if (match && !process.env[match[1]])
        process.env[match[1]] = match[2].replace(/^"|"$/g, "")
    }
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL ?? ""
    if (!/^http:\/\/(127\.0\.0\.1|localhost):54321$/.test(url))
      throw new Error("Local Supabase required")
    const anonKey = process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? ""
    async function signIn(email: string) {
      const client = createClient(url, anonKey, {
        auth: { persistSession: false },
      })
      const result = await client.auth.signInWithPassword({
        email,
        password: process.env.CANOPY_TEST_PASSWORD ?? "canopy-test-password",
      })
      expect(result.error).toBeNull()
      return client
    }
    hr = await signIn("andrew.bird@canopy.test")
    itAgent = await signIn("theo.nash@canopy.test")
  })

  it("denies IT HR tickets, parts and messages through PostgREST", async () => {
    const [tickets, parts, messages, shared] = await Promise.all([
      itAgent.from("helpdesk_tickets").select("id").eq("id", 1001),
      itAgent
        .from("helpdesk_ticket_parts")
        .select("id")
        .eq("department_code", "hr"),
      itAgent
        .from("helpdesk_messages")
        .select("id")
        .in("part_id", [privatePart, sharedHrPart]),
      itAgent
        .from("helpdesk_ticket_parts")
        .select("department_code,subject")
        .eq("ticket_id", 1003),
    ])
    for (const result of [tickets, parts, messages, shared])
      expect(result.error).toBeNull()
    expect(tickets.data).toEqual([])
    expect(parts.data).toEqual([])
    expect(messages.data).toEqual([])
    expect(shared.data).toEqual([
      { department_code: "it", subject: "Laptop access — Sam Ortiz" },
    ])
  })

  it("allows HR to see its ticket and private part of the shared ticket", async () => {
    const [tickets, parts, messages] = await Promise.all([
      hr.from("helpdesk_tickets").select("id").eq("id", 1001),
      hr.from("helpdesk_ticket_parts").select("id").eq("id", sharedHrPart),
      hr
        .from("helpdesk_messages")
        .select("body")
        .eq("part_id", sharedHrPart)
        .eq("kind", "internal_note"),
    ])
    for (const result of [tickets, parts, messages])
      expect(result.error).toBeNull()
    expect(tickets.data).toEqual([{ id: 1001 }])
    expect(parts.data).toEqual([{ id: sharedHrPart }])
    expect(messages.data?.[0]?.body).toContain("private benefits")
  })
})
