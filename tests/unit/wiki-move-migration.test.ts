import { readFileSync } from "node:fs"

import { PGlite } from "@electric-sql/pglite"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const migration = readFileSync(
  "supabase/migrations/202611300001_wiki_move_tracker.sql",
  "utf8"
)

const USER_A = "00000000-0000-4000-8000-000000000001"
const USER_B = "00000000-0000-4000-8000-000000000002"
const DEPT_A = "00000000-0000-4000-8000-000000000010"
const DEPT_B = "00000000-0000-4000-8000-000000000011"
const PAGE = "00000000-0000-4000-8000-000000000020"
const FOLDER = "00000000-0000-4000-8000-000000000021"
const ARCHIVED = "00000000-0000-4000-8000-000000000022"
const DRIVE = "https://drive.google.com/file/d/abc/view"

async function bootstrap() {
  const db = new PGlite()
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create schema app_private;
    grant usage on schema public, auth, app_private to authenticated, anon, service_role;
    create table auth.users (id uuid primary key);
    create table public.support_directory_sections (
      id uuid primary key,
      kind text not null,
      title text not null
    );
    create table public.wiki_nodes (
      id uuid primary key,
      parent_id uuid,
      type text,
      status text,
      title text
    );
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('test.user', true), '')::uuid
    $$;
    create function public.user_has_permission_code(uuid, text) returns boolean
      language sql stable as $$
      select current_setting('test.allowed', true) = 'yes'
        and $2 = 'wiki.manage'
        and $1 = auth.uid()
    $$;
    create function app_private.milo_can_access_wiki_node(target_id text)
      returns boolean language sql stable as $$
      select exists (
        select 1 from public.wiki_nodes n
        where n.id::text = target_id
          and n.type = 'page'
          and n.status is distinct from 'archived'
      ) and current_setting('test.can_access', true) is distinct from 'no'
    $$;
    insert into auth.users(id) values ('${USER_A}'), ('${USER_B}');
    insert into public.support_directory_sections(id, kind, title) values
      ('${DEPT_A}', 'department', 'Originating'),
      ('${DEPT_B}', 'department', 'Operations');
    insert into public.wiki_nodes(id, type, status, title) values
      ('${PAGE}', 'page', 'published', 'Hub page'),
      ('${FOLDER}', 'folder', 'published', 'A folder'),
      ('${ARCHIVED}', 'page', 'archived', 'Archived page');
  `)
  await db.exec(migration)
  await db.exec(migration)
  return db
}

async function insertItem(db: PGlite, sourceKey: string, extras: string = "") {
  const result = await db.query<{ id: string }>(
    `insert into public.wiki_move_items (
      source_key, source, title, url, item_type, department_id,
      department_title_snapshot, seed_department_id, department_source
    ) values ($1, 'training_wiki', 'Disaster Recovery plan', $2, 'gdrive_file',
      $3, 'Originating', $3, 'seed') ${extras}
    returning id`,
    [sourceKey, DRIVE, DEPT_A]
  )
  return result.rows[0].id
}

async function asUser(db: PGlite, user: string, allowed: "yes" | "no") {
  await db.query("select set_config('test.user', $1, false)", [user])
  await db.query("select set_config('test.allowed', $1, false)", [allowed])
  await db.exec("set role authenticated")
}

async function resetRole(db: PGlite) {
  await db.exec("reset role")
}

describe("wiki move tracker migration", { timeout: 60_000 }, () => {
  let db: PGlite

  beforeAll(async () => {
    db = await bootstrap()
  })

  afterAll(async () => {
    await db?.close()
  })

  it("is idempotent and revokes execute from anon", async () => {
    const anonDecide = await db.query<{ allowed: boolean }>(
      "select has_function_privilege('anon', 'public.wiki_move_decide(uuid,integer,text,text,text,uuid)', 'execute') as allowed"
    )
    const anonReassign = await db.query<{ allowed: boolean }>(
      "select has_function_privilege('anon', 'public.wiki_move_reassign(uuid,integer,uuid,text)', 'execute') as allowed"
    )
    const anonUndo = await db.query<{ allowed: boolean }>(
      "select has_function_privilege('anon', 'public.wiki_move_undo(uuid,uuid,integer)', 'execute') as allowed"
    )
    expect(anonDecide.rows[0].allowed).toBe(false)
    expect(anonReassign.rows[0].allowed).toBe(false)
    expect(anonUndo.rows[0].allowed).toBe(false)
  })

  it("rejects off-allowlist URLs at the database check", async () => {
    await resetRole(db)
    await expect(
      db.query(
        `insert into public.wiki_move_items (source_key, source, title, url, item_type)
         values ('bad-js', 'training_wiki', 'x', 'javascript:alert(1)', 'gdrive_file')`
      )
    ).rejects.toThrow(/wiki_move_items_url_check|violates check/i)
    await expect(
      db.query(
        `insert into public.wiki_move_items (source_key, source, title, url, item_type)
         values ('bad-http', 'training_wiki', 'x', 'http://drive.google.com/file/d/abc/view', 'gdrive_file')`
      )
    ).rejects.toThrow(/wiki_move_items_url_check|violates check/i)
    await expect(
      db.query(
        `insert into public.wiki_move_items (source_key, source, title, url, item_type)
         values ('bad-host', 'training_wiki', 'x', 'https://evil.example.com/file', 'gdrive_file')`
      )
    ).rejects.toThrow(/wiki_move_items_url_check|violates check/i)
  })

  it("hides rows from users without wiki.manage and forbids direct writes and RPCs", async () => {
    await resetRole(db)
    const id = await insertItem(db, `rls-${Date.now()}`)
    await asUser(db, USER_A, "no")
    expect(
      (await db.query("select id from public.wiki_move_items")).rows
    ).toEqual([])
    expect(
      (await db.query("select id from public.wiki_move_events")).rows
    ).toEqual([])
    await expect(
      db.query(
        `insert into public.wiki_move_items (source_key, source, title, url, item_type)
         values ('direct', 'training_wiki', 'x', $1, 'gdrive_file')`,
        [DRIVE]
      )
    ).rejects.toThrow()
    await expect(
      db.query(
        "update public.wiki_move_items set title = 'nope' where id = $1",
        [id]
      )
    ).rejects.toThrow()
    await expect(
      db.query("delete from public.wiki_move_items where id = $1", [id])
    ).rejects.toThrow()
    await expect(
      db.query("select public.wiki_move_decide($1, 1, 'moved')", [id])
    ).rejects.toThrow(/forbidden/)
    await resetRole(db)
    await asUser(db, USER_A, "yes")
    expect(
      (
        await db.query("select id from public.wiki_move_items where id = $1", [
          id,
        ])
      ).rows
    ).toEqual([{ id }])
    const version = await db.query<{ wiki_move_decide: number }>(
      "select public.wiki_move_decide($1, 1, 'moved')",
      [id]
    )
    expect(version.rows[0].wiki_move_decide).toBe(2)
    await resetRole(db)
  })

  it("rejects a stale expected version on decide and reassign with no write", async () => {
    await resetRole(db)
    const id = await insertItem(db, `stale-${Date.now()}`)
    await asUser(db, USER_A, "yes")
    await expect(
      db.query("select public.wiki_move_decide($1, 99, 'moved')", [id])
    ).rejects.toThrow(/This changed since; use Change/)
    await expect(
      db.query("select public.wiki_move_reassign($1, 99, $2)", [id, DEPT_B])
    ).rejects.toThrow(/This changed since; use Change/)
    await resetRole(db)
    const item = await db.query<{ status: string; version: number }>(
      "select status, version from public.wiki_move_items where id = $1",
      [id]
    )
    expect(item.rows[0]).toEqual({ status: "todo", version: 1 })
    const events = await db.query(
      "select id from public.wiki_move_events where item_id = $1",
      [id]
    )
    expect(events.rows).toEqual([])
  })

  it("undoes only the caller's own latest action while the version is unchanged", async () => {
    await resetRole(db)
    const id = await insertItem(db, `undo-${Date.now()}`)
    await asUser(db, USER_A, "yes")
    await db.query("select public.wiki_move_reassign($1, 1, $2)", [id, DEPT_B])
    const event = await db.query<{ id: string }>(
      "select id from public.wiki_move_events where item_id = $1 order by created_at desc limit 1",
      [id]
    )
    const eventId = event.rows[0].id
    await resetRole(db)
    await asUser(db, USER_B, "yes")
    await expect(
      db.query("select public.wiki_move_undo($1, $2, 2)", [id, eventId])
    ).rejects.toThrow(/You can only undo your own action/)
    await resetRole(db)
    await asUser(db, USER_A, "yes")
    await db.query("select public.wiki_move_decide($1, 2, 'moved')", [id])
    await expect(
      db.query("select public.wiki_move_undo($1, $2, 3)", [id, eventId])
    ).rejects.toThrow(/This changed since; use Change/)
    const latest = await db.query<{ id: string }>(
      "select id from public.wiki_move_events where item_id = $1 order by created_at desc, id desc limit 1",
      [id]
    )
    await db.query("select public.wiki_move_undo($1, $2, 3)", [
      id,
      latest.rows[0].id,
    ])
    await resetRole(db)
    const item = await db.query<{
      status: string
      department_id: string
      department_source: string
      version: number
    }>(
      "select status, department_id, department_source, version from public.wiki_move_items where id = $1",
      [id]
    )
    expect(item.rows[0].status).toBe("todo")
    expect(item.rows[0].department_id).toBe(DEPT_B)
    expect(item.rows[0].department_source).toBe("manual")
    expect(item.rows[0].version).toBe(4)
  })

  it("rejects reassign of a done item and invalid hub pages", async () => {
    await resetRole(db)
    const id = await insertItem(db, `done-${Date.now()}`)
    await asUser(db, USER_A, "yes")
    await db.query("select public.wiki_move_decide($1, 1, 'moved')", [id])
    await expect(
      db.query("select public.wiki_move_reassign($1, 2, $2)", [id, DEPT_B])
    ).rejects.toThrow(/Only To do items can be sent to another team/)
    await db.query("select public.wiki_move_decide($1, 2, 'reopen')", [id])
    await expect(
      db.query(
        "select public.wiki_move_decide($1, 3, 'moved', null, null, $2)",
        [id, FOLDER]
      )
    ).rejects.toThrow(/hub_page_invalid/)
    await expect(
      db.query(
        "select public.wiki_move_decide($1, 3, 'moved', null, null, $2)",
        [id, ARCHIVED]
      )
    ).rejects.toThrow(/hub_page_invalid/)
    await db.query(
      "select public.wiki_move_decide($1, 3, 'not_needed', 'other', 'Dropped on purpose')",
      [id]
    )
    await resetRole(db)
    const item = await db.query<{ status: string; reason: string }>(
      "select status, reason from public.wiki_move_items where id = $1",
      [id]
    )
    expect(item.rows[0]).toEqual({ status: "not_needed", reason: "other" })
  })

  it("keeps decisions on a re-seed-style crawl update and flags needs_recheck and missing_from_crawl", async () => {
    await resetRole(db)
    const kept = await insertItem(db, `reseed-kept-${Date.now()}`)
    const gone = await insertItem(db, `reseed-gone-${Date.now()}`)
    await asUser(db, USER_A, "yes")
    await db.query("select public.wiki_move_decide($1, 1, 'moved')", [kept])
    await db.query(
      "select public.wiki_move_decide($1, 1, 'not_needed', 'outdated')",
      [gone]
    )
    await resetRole(db)
    await db.query(
      `update public.wiki_move_items
       set title = 'Changed title',
           url = 'https://docs.google.com/document/d/new/edit',
           needs_recheck = true,
           seen_in_crawl_at = now()
       where id = $1`,
      [kept]
    )
    await db.query(
      `update public.wiki_move_items
       set missing_from_crawl = true
       where id = $1`,
      [gone]
    )
    const keptRow = await db.query<{
      status: string
      decided_by: string
      needs_recheck: boolean
      version: number
    }>(
      "select status, decided_by::text as decided_by, needs_recheck, version from public.wiki_move_items where id = $1",
      [kept]
    )
    expect(keptRow.rows[0].status).toBe("moved")
    expect(keptRow.rows[0].decided_by).toBe(USER_A)
    expect(keptRow.rows[0].needs_recheck).toBe(true)
    expect(keptRow.rows[0].version).toBe(2)
    const goneRow = await db.query<{
      status: string
      missing_from_crawl: boolean
    }>(
      "select status, missing_from_crawl from public.wiki_move_items where id = $1",
      [gone]
    )
    expect(goneRow.rows[0]).toEqual({
      status: "not_needed",
      missing_from_crawl: true,
    })
    const eventCount = await db.query<{ count: number }>(
      "select count(*)::int as count from public.wiki_move_events where item_id in ($1, $2)",
      [kept, gone]
    )
    expect(eventCount.rows[0].count).toBe(2)
  })
})
