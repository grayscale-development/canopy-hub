import { readFileSync } from "node:fs"

import { PGlite } from "@electric-sql/pglite"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const migration = readFileSync(
  "supabase/migrations/202612040007_wiki_autosave.sql",
  "utf8"
)
const rollback = readFileSync(
  "supabase/rollbacks/202612040007_wiki_autosave.sql",
  "utf8"
)

const MANAGER = "11111111-1111-4111-8111-111111111111"
const READER = "22222222-2222-4222-8222-222222222222"
const OTHER = "33333333-3333-4333-8333-333333333333"
const SESSION = "44444444-4444-4444-8444-444444444444"
const SESSION_B = "55555555-5555-4555-8555-555555555555"

type AutosaveRow = {
  ok: boolean
  code?: string
  content_version?: number | string
  revision_id?: string | null
  coalesced?: boolean
  idempotent?: boolean
}

function parseResult(value: unknown): AutosaveRow {
  if (typeof value === "string") return JSON.parse(value) as AutosaveRow
  return value as AutosaveRow
}

export function registerWikiAutosaveSqlTests() {
  describe("wiki autosave sql", () => {
    let db: PGlite

    beforeAll(async () => {
      db = new PGlite()
      await db.exec(`
        create role anon;
        create role authenticated;
        create role service_role;
        create schema auth;
        create schema app_private;
        grant usage on schema public to authenticated, service_role;
        grant usage on schema app_private to authenticated, service_role;
        create function auth.uid() returns uuid language sql stable as $$
          select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
        $$;
        create table public.permissions (
          id uuid primary key default gen_random_uuid(),
          code text unique not null
        );
        create table public.user_permissions (
          user_id uuid not null,
          permission_id uuid not null references public.permissions(id)
        );
        create function public.user_has_permission_code(p_user_id uuid, p_code text)
        returns boolean language sql stable as $$
          select exists (
            select 1
            from public.permissions p
            join public.user_permissions up on up.permission_id = p.id
            where up.user_id = p_user_id and p.code = p_code
          );
        $$;
        create function public.set_updated_at()
        returns trigger language plpgsql as $$
        begin
          new.updated_at = now();
          return new;
        end;
        $$;
        create table public.wiki_nodes (
          id uuid primary key default gen_random_uuid(),
          parent_id uuid,
          type text not null,
          slug text not null default 'page',
          title text not null default 'Page',
          status text not null default 'published',
          sort_order integer not null default 0,
          tags text[] not null default '{}',
          import_content_hash text,
          short_id bigint,
          current_revision_id uuid,
          created_by uuid,
          updated_by uuid,
          created_at timestamptz not null default now(),
          updated_at timestamptz not null default now()
        );
        create table public.wiki_page_revisions (
          id uuid primary key default gen_random_uuid(),
          node_id uuid not null references public.wiki_nodes(id),
          blocks jsonb not null,
          plain_text text not null default '',
          change_note text,
          created_by uuid,
          created_at timestamptz not null default now()
        );
        alter table public.wiki_nodes
          add constraint wiki_nodes_current_revision_fk
          foreign key (current_revision_id) references public.wiki_page_revisions(id);
        create trigger trg_wiki_nodes_updated_at
        before update on public.wiki_nodes
        for each row execute function public.set_updated_at();
        create table public.milo_edit_proposals (
          id uuid primary key default gen_random_uuid(),
          base_revision_id uuid,
          applied_revision_id uuid,
          undone_revision_id uuid
        );
        create table public.milo_edit_audit (
          id uuid primary key default gen_random_uuid(),
          base_revision_id uuid,
          new_revision_id uuid
        );
        create table app_private.wiki_link_rewrite_audit (
          old_revision_id uuid,
          new_revision_id uuid
        );
        create table app_private.wiki_link_rewrite_rollbacks (
          revision_id uuid
        );
        create table public.wiki_alerts (
          id uuid primary key default gen_random_uuid(),
          status text not null default 'open',
          page_id uuid,
          other_page_id uuid,
          recommendation jsonb
        );
        insert into public.permissions (id, code)
        values ('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'wiki.manage');
        insert into public.user_permissions (user_id, permission_id)
        values
          ('${MANAGER}', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'),
          ('${OTHER}', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa');
      `)
      await db.exec(migration)
      await db.exec(migration)
    }, 60_000)

    afterAll(async () => {
      await db?.close()
    })

    async function asUser(userId: string | null) {
      await db.exec(
        `select set_config('request.jwt.claim.sub', '${userId ?? ""}', false)`
      )
    }

    async function autosave(input: {
      nodeId: string
      version: number
      blocks?: unknown
      text?: string
      sessionId?: string
      editSeq?: number | null
    }) {
      const result = await db.query<{ result: unknown }>(
        `select public.autosave_wiki_page($1::uuid, $2::bigint, $3::jsonb, $4::text, $5::uuid, $6::bigint) as result`,
        [
          input.nodeId,
          input.version,
          JSON.stringify(input.blocks ?? [{ type: "paragraph", content: "Hello" }]),
          input.text ?? "Hello",
          input.sessionId ?? SESSION,
          input.editSeq ?? null,
        ]
      )
      return parseResult(result.rows[0]?.result)
    }

    async function makePage(id: string) {
      await db.query(
        `insert into public.wiki_nodes (id, type, slug, title, status)
         values ($1::uuid, 'page', 'page', 'Page', 'published')`,
        [id]
      )
    }

    async function revisionCount(nodeId: string) {
      const result = await db.query<{ n: number }>(
        `select count(*)::int as n from public.wiki_page_revisions where node_id = $1::uuid`,
        [nodeId]
      )
      return result.rows[0]?.n ?? 0
    }

    async function versionOf(nodeId: string) {
      const result = await db.query<{ content_version: number | string }>(
        `select content_version from public.wiki_nodes where id = $1::uuid`,
        [nodeId]
      )
      return Number(result.rows[0]?.content_version)
    }

    it("does not mention the retired permission literal", () => {
      expect(migration.toLowerCase()).not.toContain("beta.1")
      expect(rollback.toLowerCase()).not.toContain("beta.1")
    })

    it("rejects anonymous and non-manager callers without writing", async () => {
      const nodeId = "10000000-0000-4000-8000-000000000010"
      await makePage(nodeId)
      await asUser(null)
      const anon = await autosave({ nodeId, version: 0 })
      expect(anon).toMatchObject({ ok: false, code: "forbidden" })
      await asUser(READER)
      const reader = await autosave({ nodeId, version: 0 })
      expect(reader).toMatchObject({ ok: false, code: "forbidden" })
      expect(await revisionCount(nodeId)).toBe(0)
      expect(await versionOf(nodeId)).toBe(0)
    })

    it("inserts once, coalesces inside the window, and conflicts on a stale version", async () => {
      const nodeId = "10000000-0000-4000-8000-000000000011"
      await makePage(nodeId)
      await asUser(MANAGER)
      const first = await autosave({
        nodeId,
        version: 0,
        blocks: [{ type: "paragraph", content: "One" }],
        text: "One",
      })
      expect(first).toMatchObject({
        ok: true,
        content_version: 1,
        coalesced: false,
      })
      expect(await revisionCount(nodeId)).toBe(1)

      const second = await autosave({
        nodeId,
        version: 1,
        blocks: [{ type: "paragraph", content: "Two" }],
        text: "Two",
      })
      expect(second).toMatchObject({
        ok: true,
        content_version: 2,
        coalesced: true,
        revision_id: first.revision_id,
      })
      expect(await revisionCount(nodeId)).toBe(1)
      const stored = await db.query<{
        blocks: unknown
        plain_text: string
        updated_at: string | null
        change_note: string | null
      }>(
        `select blocks, plain_text, updated_at, change_note
         from public.wiki_page_revisions where id = $1::uuid`,
        [first.revision_id]
      )
      const row = stored.rows[0]
      expect(JSON.stringify(row?.blocks)).toContain("Two")
      expect(row?.plain_text).toBe("Two")
      expect(row?.updated_at).toBeTruthy()
      expect(row?.change_note).toBeNull()

      const stale = await autosave({ nodeId, version: 1, text: "Nope" })
      expect(stale).toMatchObject({
        ok: false,
        code: "conflict",
        content_version: 2,
      })
      expect(await revisionCount(nodeId)).toBe(1)
      expect(await versionOf(nodeId)).toBe(2)
    })

    it("inserts for a new session, an old row, another manager, and a referenced revision", async () => {
      const nodeId = "10000000-0000-4000-8000-000000000012"
      await makePage(nodeId)
      await asUser(MANAGER)
      const first = await autosave({ nodeId, version: 0 })
      const freshSession = await autosave({
        nodeId,
        version: 1,
        sessionId: SESSION_B,
        text: "New session",
      })
      expect(freshSession.coalesced).toBe(false)
      expect(freshSession.revision_id).not.toBe(first.revision_id)
      expect(await revisionCount(nodeId)).toBe(2)

      await db.exec("begin")
      await db.query(
        `update public.wiki_page_revisions
         set created_at = now() - interval '10 minutes'
         where id = $1::uuid`,
        [freshSession.revision_id]
      )
      const boundary = await autosave({
        nodeId,
        version: Number(freshSession.content_version),
        sessionId: SESSION_B,
        text: "Boundary",
      })
      await db.exec("commit")
      expect(boundary.coalesced).toBe(true)
      expect(await revisionCount(nodeId)).toBe(2)

      await db.exec("begin")
      await db.query(
        `update public.wiki_page_revisions
         set created_at = now() - interval '10 minutes 1 second'
         where id = $1::uuid`,
        [freshSession.revision_id]
      )
      const expired = await autosave({
        nodeId,
        version: Number(boundary.content_version),
        sessionId: SESSION_B,
        text: "Expired",
      })
      await db.exec("commit")
      expect(expired.coalesced).toBe(false)
      expect(await revisionCount(nodeId)).toBe(3)

      await asUser(OTHER)
      const other = await autosave({
        nodeId,
        version: Number(expired.content_version),
        sessionId: SESSION_B,
        text: "Other manager",
      })
      expect(other.coalesced).toBe(false)
      const owner = await db.query<{ created_by: string }>(
        `select created_by from public.wiki_page_revisions where id = $1::uuid`,
        [other.revision_id]
      )
      expect(owner.rows[0]?.created_by).toBe(OTHER)

      const beforeBlocks = await db.query<{ blocks: unknown }>(
        `select blocks from public.wiki_page_revisions where id = $1::uuid`,
        [other.revision_id]
      )
      await db.query(
        `insert into public.milo_edit_audit (base_revision_id, new_revision_id)
         values ($1::uuid, $1::uuid)`,
        [other.revision_id]
      )
      await asUser(OTHER)
      const referenced = await autosave({
        nodeId,
        version: Number(other.content_version),
        sessionId: SESSION_B,
        text: "After reference",
      })
      expect(referenced.coalesced).toBe(false)
      expect(referenced.revision_id).not.toBe(other.revision_id)
      const afterBlocks = await db.query<{ blocks: unknown }>(
        `select blocks from public.wiki_page_revisions where id = $1::uuid`,
        [other.revision_id]
      )
      expect(afterBlocks.rows[0]?.blocks).toEqual(beforeBlocks.rows[0]?.blocks)
    })

    it("treats an open alert as a reference and a pointer move as a conflict", async () => {
      const nodeId = "10000000-0000-4000-8000-000000000013"
      const otherPage = "10000000-0000-4000-8000-000000000014"
      await makePage(nodeId)
      await makePage(otherPage)
      await asUser(MANAGER)
      const first = await autosave({ nodeId, version: 0, text: "Alert base" })
      await db.query(
        `insert into public.wiki_alerts (page_id, other_page_id, status, recommendation)
         values ($1::uuid, $2::uuid, 'open', jsonb_build_object('baseRevisionId', $3::text))`,
        [nodeId, otherPage, first.revision_id]
      )
      const next = await autosave({
        nodeId,
        version: Number(first.content_version),
        text: "After alert",
      })
      expect(next.coalesced).toBe(false)
      const oldText = await db.query<{ plain_text: string }>(
        `select plain_text from public.wiki_page_revisions where id = $1::uuid`,
        [first.revision_id]
      )
      expect(oldText.rows[0]?.plain_text).toBe("Alert base")

      const moved = "10000000-0000-4000-8000-000000000099"
      await db.query(
        `insert into public.wiki_page_revisions (id, node_id, blocks, plain_text, created_by)
         values ($1::uuid, $2::uuid, '[]'::jsonb, 'restored', $3::uuid)`,
        [moved, nodeId, MANAGER]
      )
      await db.query(
        `update public.wiki_nodes set current_revision_id = $1::uuid where id = $2::uuid`,
        [moved, nodeId]
      )
      const bumped = await versionOf(nodeId)
      expect(bumped).toBe(Number(next.content_version) + 1)
      const conflict = await autosave({
        nodeId,
        version: Number(next.content_version),
        text: "Too late",
      })
      expect(conflict).toMatchObject({ ok: false, code: "conflict" })
      expect(await versionOf(nodeId)).toBe(bumped)
    })

    it("grants execute only to the roles that should call each function", async () => {
      const privileges = await db.query<{
        anon_exec: boolean
        auth_exec: boolean
        public_exec: boolean
        list_auth: boolean
        list_service: boolean
        referenced_auth: boolean
        claim_auth: boolean
        claim_service: boolean
      }>(`
        select
          has_function_privilege('anon', 'public.autosave_wiki_page(uuid,bigint,jsonb,text,uuid,bigint)', 'execute') as anon_exec,
          has_function_privilege('authenticated', 'public.autosave_wiki_page(uuid,bigint,jsonb,text,uuid,bigint)', 'execute') as auth_exec,
          has_function_privilege('public', 'public.autosave_wiki_page(uuid,bigint,jsonb,text,uuid,bigint)', 'execute') as public_exec,
          has_function_privilege('authenticated', 'public.list_wiki_pages_needing_reindex(integer)', 'execute') as list_auth,
          has_function_privilege('service_role', 'public.list_wiki_pages_needing_reindex(integer)', 'execute') as list_service,
          has_function_privilege('authenticated', 'app_private.wiki_revision_is_referenced(uuid)', 'execute') as referenced_auth,
          has_function_privilege('authenticated', 'public.claim_wiki_reindex(uuid)', 'execute') as claim_auth,
          has_function_privilege('service_role', 'public.claim_wiki_reindex(uuid)', 'execute') as claim_service
      `)
      expect(privileges.rows[0]).toEqual({
        anon_exec: false,
        auth_exec: true,
        public_exec: false,
        list_auth: false,
        list_service: true,
        referenced_auth: false,
        claim_auth: false,
        claim_service: true,
      })
    })

    it("lists only idle pages whose indexed version is behind", async () => {
      const stale = "10000000-0000-4000-8000-000000000021"
      const fresh = "10000000-0000-4000-8000-000000000022"
      const current = "10000000-0000-4000-8000-000000000023"
      await makePage(stale)
      await makePage(fresh)
      await makePage(current)
      await db.exec("alter table public.wiki_nodes disable trigger trg_wiki_nodes_updated_at")
      await db.exec(`
        update public.wiki_nodes
        set content_version = 2,
            indexed_content_version = 1,
            updated_at = now() - interval '3 minutes'
        where id = '${stale}';
        update public.wiki_nodes
        set content_version = 2,
            indexed_content_version = 1,
            updated_at = now()
        where id = '${fresh}';
        update public.wiki_nodes
        set content_version = 2,
            indexed_content_version = 2,
            updated_at = now() - interval '3 minutes'
        where id = '${current}';
      `)
      await db.exec("alter table public.wiki_nodes enable trigger trg_wiki_nodes_updated_at")
      const listed = await db.query<{ id: string }>(
        "select id from public.list_wiki_pages_needing_reindex(20)"
      )
      const ids = listed.rows.map((row) => row.id)
      expect(ids).toContain(stale)
      expect(ids).not.toContain(fresh)
      expect(ids).not.toContain(current)
    })

    it("treats a same-session replay as success and applies only a newer edit seq", async () => {
      const nodeId = "10000000-0000-4000-8000-000000000031"
      await makePage(nodeId)
      await asUser(MANAGER)
      const blocks = [{ type: "paragraph", content: "Same" }]
      const first = await autosave({
        nodeId,
        version: 0,
        blocks,
        text: "Same",
        editSeq: 1,
      })
      expect(first).toMatchObject({ ok: true, content_version: 1 })
      const replay = await autosave({
        nodeId,
        version: 0,
        blocks,
        text: "Same",
        editSeq: 1,
      })
      expect(replay).toMatchObject({
        ok: true,
        idempotent: true,
        content_version: 1,
        revision_id: first.revision_id,
      })
      expect(await versionOf(nodeId)).toBe(1)
      expect(await revisionCount(nodeId)).toBe(1)

      const newer = await autosave({
        nodeId,
        version: 0,
        blocks: [{ type: "paragraph", content: "Newer" }],
        text: "Newer",
        editSeq: 2,
      })
      expect(newer).toMatchObject({
        ok: true,
        content_version: 2,
        coalesced: true,
        revision_id: first.revision_id,
      })

      const older = await autosave({
        nodeId,
        version: 0,
        blocks: [{ type: "paragraph", content: "Older" }],
        text: "Older",
        editSeq: 1,
      })
      expect(older).toMatchObject({
        ok: true,
        idempotent: true,
        content_version: 2,
      })
      const stored = await db.query<{ plain_text: string }>(
        `select plain_text from public.wiki_page_revisions where id = $1::uuid`,
        [first.revision_id]
      )
      expect(stored.rows[0]?.plain_text).toBe("Newer")

      const otherSession = await autosave({
        nodeId,
        version: 0,
        blocks: [{ type: "paragraph", content: "Other tab" }],
        text: "Other tab",
        sessionId: SESSION_B,
        editSeq: 9,
      })
      expect(otherSession).toMatchObject({ ok: false, code: "conflict" })
      expect(stored.rows[0]?.plain_text).toBe("Newer")
    })

    it("rejects an archived page and keeps index stamps off updated_at", async () => {
      const nodeId = "10000000-0000-4000-8000-000000000032"
      await makePage(nodeId)
      await asUser(MANAGER)
      await autosave({ nodeId, version: 0, text: "Live", editSeq: 1 })
      await db.exec("alter table public.wiki_nodes disable trigger trg_wiki_nodes_updated_at")
      await db.query(
        `update public.wiki_nodes set updated_at = '2000-01-01T00:00:00Z' where id = $1::uuid`,
        [nodeId]
      )
      await db.exec("alter table public.wiki_nodes enable trigger trg_wiki_nodes_updated_at")
      const before = await db.query<{
        updated_at: string
        content_version: number | string
      }>(
        `select updated_at, content_version from public.wiki_nodes where id = $1::uuid`,
        [nodeId]
      )
      await db.query(
        `update public.wiki_nodes
         set indexed_content_version = content_version,
             knowledge_indexed_at = now(),
             knowledge_index_claimed_at = now()
         where id = $1::uuid`,
        [nodeId]
      )
      const stamped = await db.query<{ updated_at: string; content_version: number | string }>(
        `select updated_at, content_version from public.wiki_nodes where id = $1::uuid`,
        [nodeId]
      )
      expect(new Date(stamped.rows[0]!.updated_at).toISOString()).toBe(
        new Date(before.rows[0]!.updated_at).toISOString()
      )
      expect(Number(stamped.rows[0]?.content_version)).toBe(
        Number(before.rows[0]?.content_version)
      )

      await db.query(
        `update public.wiki_nodes set status = 'archived' where id = $1::uuid`,
        [nodeId]
      )
      const archived = await db.query<{
        updated_at: string
        content_version: number | string
      }>(
        `select updated_at, content_version from public.wiki_nodes where id = $1::uuid`,
        [nodeId]
      )
      expect(new Date(archived.rows[0]!.updated_at).toISOString()).not.toBe(
        new Date(before.rows[0]!.updated_at).toISOString()
      )
      expect(Number(archived.rows[0]?.content_version)).toBe(
        Number(before.rows[0]?.content_version)
      )
      const denied = await autosave({ nodeId, version: 1, text: "After archive" })
      expect(denied).toMatchObject({ ok: false, code: "not_found" })
      expect(await revisionCount(nodeId)).toBe(1)
    })

    it("claims one reindex at a time and hides the claim from authenticated", async () => {
      const nodeId = "10000000-0000-4000-8000-000000000033"
      await makePage(nodeId)
      await db.query(
        `update public.wiki_nodes
         set content_version = 2, indexed_content_version = 1
         where id = $1::uuid`,
        [nodeId]
      )
      const first = await db.query<{ result: { claimed?: boolean; reason?: string } }>(
        `select public.claim_wiki_reindex($1::uuid) as result`,
        [nodeId]
      )
      const claim = parseResult(first.rows[0]?.result)
      expect(claim).toMatchObject({ claimed: true })
      const second = await db.query<{ result: unknown }>(
        `select public.claim_wiki_reindex($1::uuid) as result`,
        [nodeId]
      )
      expect(parseResult(second.rows[0]?.result)).toMatchObject({
        claimed: false,
        reason: "in_progress",
      })
      const stampedAt = await db.query<{ updated_at: string }>(
        `select updated_at from public.wiki_nodes where id = $1::uuid`,
        [nodeId]
      )
      await db.query(
        `update public.wiki_nodes
         set indexed_content_version = content_version,
             knowledge_indexed_at = now()
         where id = $1::uuid`,
        [nodeId]
      )
      const current = await db.query<{ result: unknown }>(
        `select public.claim_wiki_reindex($1::uuid) as result`,
        [nodeId]
      )
      expect(parseResult(current.rows[0]?.result)).toMatchObject({
        claimed: false,
        reason: "current",
      })
      const after = await db.query<{ updated_at: string }>(
        `select updated_at from public.wiki_nodes where id = $1::uuid`,
        [nodeId]
      )
      expect(new Date(after.rows[0]!.updated_at).toISOString()).toBe(
        new Date(stampedAt.rows[0]!.updated_at).toISOString()
      )

      await db.exec("set role authenticated")
      try {
        await expect(
          db.query(`select public.claim_wiki_reindex($1::uuid)`, [nodeId])
        ).rejects.toThrow(/permission denied/i)
      } finally {
        await db.exec("reset role")
      }
    })

    it("lets an authenticated manager call the wrapper", async () => {
      const nodeId = "10000000-0000-4000-8000-000000000030"
      await makePage(nodeId)
      await asUser(MANAGER)
      await db.exec("set role authenticated")
      try {
        const result = await autosave({ nodeId, version: 0, text: "As role" })
        expect(result).toMatchObject({ ok: true, content_version: 1, coalesced: false })
      } finally {
        await db.exec("reset role")
      }
    })
  })

  describe("wiki autosave sql rollback", () => {
    it("drops the functions, trigger, and columns", async () => {
      const db = new PGlite()
      try {
        await db.exec(`
          create role anon; create role authenticated; create role service_role;
          create schema auth; create schema app_private;
          create function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;
          create function public.user_has_permission_code(uuid, text) returns boolean language sql stable as $$ select true $$;
          create function public.set_updated_at()
          returns trigger language plpgsql as $$
          begin
            new.updated_at = now();
            return new;
          end;
          $$;
          create table public.wiki_nodes (
            id uuid primary key,
            parent_id uuid,
            type text not null,
            slug text not null default 'page',
            title text not null default 'Page',
            status text not null default 'published',
            sort_order integer not null default 0,
            tags text[] not null default '{}',
            import_content_hash text,
            short_id bigint,
            current_revision_id uuid,
            updated_by uuid,
            updated_at timestamptz not null default now(),
            content_version bigint not null default 0
          );
          create table public.wiki_page_revisions (
            id uuid primary key,
            node_id uuid,
            blocks jsonb not null,
            plain_text text not null default '',
            change_note text,
            created_by uuid,
            created_at timestamptz not null default now()
          );
          create table public.milo_edit_proposals (base_revision_id uuid, applied_revision_id uuid, undone_revision_id uuid);
          create table public.milo_edit_audit (base_revision_id uuid, new_revision_id uuid);
          create table app_private.wiki_link_rewrite_audit (old_revision_id uuid, new_revision_id uuid);
          create table app_private.wiki_link_rewrite_rollbacks (revision_id uuid);
          create table public.wiki_alerts (status text, recommendation jsonb);
        `)
        await db.exec(migration)
        await db.exec(rollback)
        const columns = await db.query<{ name: string }>(`
          select column_name as name
          from information_schema.columns
          where table_schema = 'public'
            and (
              (table_name = 'wiki_nodes' and column_name in (
                'content_version', 'indexed_content_version', 'knowledge_indexed_at', 'knowledge_index_claimed_at'
              ))
              or (table_name = 'wiki_page_revisions' and column_name in (
                'editor_session_id', 'updated_at', 'editor_edit_seq'
              ))
            )
        `)
        expect(columns.rows).toEqual([])
        const functions = await db.query<{ name: string }>(`
          select p.proname as name
          from pg_proc p
          join pg_namespace n on n.oid = p.pronamespace
          where p.proname in (
            'autosave_wiki_page',
            'wiki_revision_is_referenced',
            'list_wiki_pages_needing_reindex',
            'bump_wiki_content_version',
            'claim_wiki_reindex',
            'wiki_nodes_set_updated_at'
          )
        `)
        expect(functions.rows).toEqual([])
      } finally {
        await db.close()
      }
    }, 60_000)
  })
}
