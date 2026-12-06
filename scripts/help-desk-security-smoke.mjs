// Offline migration/RLS smoke for environments where the Vitest runner cannot spawn.
import { readFile } from "node:fs/promises"
import assert from "node:assert/strict"
import { PGlite } from "@electric-sql/pglite"

const db = new PGlite()
try {
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create schema auth; create schema app_private;
    grant usage on schema auth, app_private to authenticated;
    create table auth.users (id uuid primary key);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.jwt() returns jsonb language sql stable as $$ select '{"user_metadata":{"full_name":"Andrew Bird"}}'::jsonb $$;
    create table public.permissions (id uuid primary key default gen_random_uuid(), name text, code text unique);
    create table public.user_permissions (user_id uuid, permission_id uuid);
    create function public.user_has_permission_code(p_user_id uuid, p_code text) returns boolean language sql stable security definer as $$
      select p_user_id = auth.uid() and exists (select 1 from public.user_permissions up join public.permissions p on p.id = up.permission_id where up.user_id = p_user_id and p.code = p_code)
    $$;
    insert into auth.users values ('10000000-0000-4000-8000-000000000001'), ('10000000-0000-4000-8000-000000000002');
  `)
  await db.exec(
    await readFile("supabase/migrations/202612060001_helpdesk.sql", "utf8")
  )
  await db.exec(`
    insert into public.user_permissions select u.id, p.id from auth.users u cross join public.permissions p where p.code in ('helpdesk.beta', 'helpdesk.agent');
    insert into public.helpdesk_department_members values ('10000000-0000-4000-8000-000000000001', 'hr'), ('10000000-0000-4000-8000-000000000002', 'it');
    insert into public.helpdesk_tickets (id, requester_name, requester_email, source) values (1001, 'Jordan', 'jordan@example.test', 'email'), (1003, 'Sam', 'sam@example.test', 'email');
    insert into public.helpdesk_ticket_parts (id, ticket_id, department_code, subject, type) values
      ('20000000-0000-4000-8000-000000000001', 1001, 'hr', 'Private case', 'Garnishment'),
      ('20000000-0000-4000-8000-000000000002', 1003, 'hr', 'Benefits', 'Benefits'),
      ('20000000-0000-4000-8000-000000000003', 1003, 'it', 'Laptop', 'Access');
    insert into public.helpdesk_messages (part_id, kind, body, author_name) values ('20000000-0000-4000-8000-000000000002', 'internal_note', 'HR private', 'Maya');
    insert into public.helpdesk_ai_suggestions (id, part_id, body) values ('30000000-0000-4000-8000-000000000001', '20000000-0000-4000-8000-000000000001', 'Original');
    set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000002'; set role authenticated;
  `)
  assert.deepEqual(
    (await db.query("select id from public.helpdesk_tickets order by id")).rows,
    [{ id: 1003 }]
  )
  assert.deepEqual(
    (await db.query("select body from public.helpdesk_messages")).rows,
    []
  )
  assert.deepEqual(
    (
      await db.query(
        "select department_code from public.helpdesk_department_members"
      )
    ).rows,
    [{ department_code: "it" }]
  )
  await assert.rejects(
    db.query(
      "select public.helpdesk_send_message('20000000-0000-4000-8000-000000000001',1001,'public_reply','forged','30000000-0000-4000-8000-000000000001')"
    )
  )
  await db.exec(
    "reset role; set request.jwt.claim.sub = '10000000-0000-4000-8000-000000000001'; set role authenticated;"
  )
  assert.deepEqual(
    (
      await db.query(
        "select public.helpdesk_send_message('20000000-0000-4000-8000-000000000001',1001,'public_reply','Edited','30000000-0000-4000-8000-000000000001') as learned"
      )
    ).rows,
    [{ learned: true }]
  )
  assert.deepEqual(
    (
      await db.query(
        "select suggestion_text,sent_text from public.helpdesk_ai_corrections"
      )
    ).rows,
    [{ suggestion_text: "Original", sent_text: "Edited" }]
  )
  await db.exec("reset role")
  await db.exec(
    await readFile("supabase/rollbacks/202612060001_helpdesk.sql", "utf8")
  )
  assert.deepEqual(
    (await db.query("select to_regclass('public.helpdesk_tickets') as name"))
      .rows,
    [{ name: null }]
  )
  console.log(
    "Help Desk offline migration, privacy, correction and rollback smoke passed."
  )
} finally {
  await db.close()
}
