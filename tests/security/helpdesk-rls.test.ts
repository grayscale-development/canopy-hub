import { readFileSync } from "node:fs"

import { PGlite } from "@electric-sql/pglite"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const hr = "10000000-0000-4000-8000-000000000001"
const itUser = "10000000-0000-4000-8000-000000000002"
const hrPart = "20000000-0000-4000-8000-000000000001"
const itPart = "20000000-0000-4000-8000-000000000002"
const privatePart = "20000000-0000-4000-8000-000000000003"
const hrMessage = "30000000-0000-4000-8000-000000000001"
const hrSuggestion = "40000000-0000-4000-8000-000000000001"
let db: PGlite

describe("Help Desk department isolation", () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth; create schema app_private;
      grant usage on schema auth, app_private to authenticated;
      create table auth.users (id uuid primary key);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      create function auth.jwt() returns jsonb language sql stable as $$
        select '{"email":"agent@canopy.test","user_metadata":{"full_name":"Demo Agent"}}'::jsonb
      $$;
      create table public.permissions (id uuid primary key default gen_random_uuid(), name text, code text unique);
      create table public.user_permissions (user_id uuid, permission_id uuid);
      create function public.user_has_permission_code(p_user_id uuid, p_code text)
      returns boolean language sql stable security definer as $$
        select p_user_id = auth.uid() and exists (
          select 1 from public.user_permissions up join public.permissions p on p.id = up.permission_id
          where up.user_id = p_user_id and p.code = p_code
        )
      $$;
      insert into auth.users values ('${hr}'), ('${itUser}');
    `)
    await db.exec(
      readFileSync("supabase/migrations/202612060001_helpdesk.sql", "utf8")
    )
    await db.exec(`
      insert into public.user_permissions
      select u.id, p.id from auth.users u cross join public.permissions p
      where p.code in ('helpdesk.beta', 'helpdesk.agent');
      insert into public.helpdesk_department_members values ('${hr}', 'hr'), ('${itUser}', 'it');
      insert into public.helpdesk_tickets (id, requester_name, requester_email, source) values
        (1001, 'Jordan Hale', 'jordan@example.test', 'email'),
        (1003, 'Sam Ortiz', 'sam@example.test', 'email');
      insert into public.helpdesk_ticket_parts (id, ticket_id, department_code, subject, type) values
        ('${privatePart}', 1001, 'hr', 'Private HR case', 'hr'),
        ('${hrPart}', 1003, 'hr', 'Benefits', 'hr'),
        ('${itPart}', 1003, 'it', 'Laptop', 'it');
      insert into public.helpdesk_messages (id, part_id, kind, body, author_name) values
        ('${hrMessage}', '${hrPart}', 'internal_note', 'Private benefits note', 'Maya'),
        (gen_random_uuid(), '${itPart}', 'public_reply', 'Laptop update', 'Theo');
      insert into public.helpdesk_ai_suggestions (id, part_id, body)
        values ('${hrSuggestion}', '${hrPart}', 'Private HR suggestion');
      insert into public.helpdesk_ai_corrections
        (part_id, suggestion_id, message_id, type, subject, requester_name, suggestion_text, sent_text, author_name)
        values ('${hrPart}', '${hrSuggestion}', '${hrMessage}', 'hr', 'Benefits', 'Sam', 'Original', 'Private correction', 'Maya');
    `)
  })

  afterAll(async () => db.close())

  async function asUser(user: string) {
    await db.exec(
      `reset role; set request.jwt.claim.sub = '${user}'; set role authenticated;`
    )
  }

  it("exposes only IT's part and messages, even on a shared ticket", async () => {
    await asUser(itUser)
    expect(
      (await db.query("select id from public.helpdesk_tickets order by id"))
        .rows
    ).toEqual([{ id: 1003 }])
    expect(
      (await db.query("select subject from public.helpdesk_ticket_parts")).rows
    ).toEqual([{ subject: "Laptop" }])
    expect(
      (await db.query("select body from public.helpdesk_messages")).rows
    ).toEqual([{ body: "Laptop update" }])
    expect(
      (
        await db.query(
          `select * from public.helpdesk_ticket_parts where department_code = 'hr'`
        )
      ).rows
    ).toEqual([])
    expect(
      (await db.query("select * from public.helpdesk_ai_suggestions")).rows
    ).toEqual([])
    expect(
      (await db.query("select * from public.helpdesk_ai_corrections")).rows
    ).toEqual([])
    expect(
      (
        await db.query(
          `update public.helpdesk_ticket_parts set status = 'closed' where id = '${hrPart}' returning id`
        )
      ).rows
    ).toEqual([])
    await expect(
      db.exec(
        `insert into public.helpdesk_messages (part_id, kind, body, author_id, author_name) values ('${hrPart}', 'internal_note', 'forged', '${itUser}', 'Theo')`
      )
    ).rejects.toThrow()
  })

  it("lets HR see its own ticket and private note, but not the IT part", async () => {
    await asUser(hr)
    expect(
      (await db.query("select id from public.helpdesk_tickets order by id"))
        .rows
    ).toEqual([{ id: 1001 }, { id: 1003 }])
    expect(
      (
        await db.query(
          "select subject from public.helpdesk_ticket_parts order by subject"
        )
      ).rows
    ).toEqual([{ subject: "Benefits" }, { subject: "Private HR case" }])
    expect(
      (await db.query("select body from public.helpdesk_messages")).rows
    ).toEqual([{ body: "Private benefits note" }])
    expect(
      (await db.query("select sent_text from public.helpdesk_ai_corrections"))
        .rows
    ).toEqual([{ sent_text: "Private correction" }])
  })

  it("saves a reply and its correction together under the caller's department", async () => {
    await asUser(itUser)
    await expect(
      db.query(
        `select public.helpdesk_send_message('${hrPart}', 1003, 'public_reply', 'forged', '${hrSuggestion}')`
      )
    ).rejects.toThrow()
    await asUser(hr)
    const result = await db.query(
      `select public.helpdesk_send_message('${hrPart}', 1003, 'public_reply', 'Edited answer', '${hrSuggestion}') as learned`
    )
    expect(result.rows).toEqual([{ learned: true }])
    const correction = await db.query(
      `select suggestion_text, sent_text, author_name from public.helpdesk_ai_corrections where sent_text = 'Edited answer'`
    )
    expect(correction.rows).toEqual([
      {
        suggestion_text: "Private HR suggestion",
        sent_text: "Edited answer",
        author_name: "Demo Agent",
      },
    ])
    const before = await db.query(
      `select count(*)::int as count from public.helpdesk_messages where part_id = '${hrPart}'`
    )
    await expect(
      db.query(
        `select public.helpdesk_send_message('${hrPart}', 1003, 'public_reply', 'Not sent', '00000000-0000-4000-8000-000000000000')`
      )
    ).rejects.toThrow()
    const after = await db.query(
      `select count(*)::int as count from public.helpdesk_messages where part_id = '${hrPart}'`
    )
    expect(after.rows).toEqual(before.rows)
  })

  it("revokes data access when the agent permission is removed", async () => {
    await db.exec(
      `reset role; delete from public.user_permissions where user_id = '${hr}' and permission_id = (select id from public.permissions where code = 'helpdesk.agent');`
    )
    await asUser(hr)
    expect(
      (await db.query("select id from public.helpdesk_tickets")).rows
    ).toEqual([])
    expect(
      (await db.query("select body from public.helpdesk_messages")).rows
    ).toEqual([])
  })
})
