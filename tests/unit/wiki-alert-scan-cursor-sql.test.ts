import fs from "node:fs"
import path from "node:path"

import { PGlite } from "@electric-sql/pglite"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

let db: PGlite

describe("wiki alert scan cursor migration", () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema app_private;
      create schema data;
      grant usage on schema app_private to service_role;
      create table public.wiki_nodes (
        id uuid primary key
      );
      create table public.wiki_alert_scan_state (
        singleton boolean primary key default true check (singleton),
        last_success_at timestamptz,
        last_page_updated_at timestamptz
      );
      alter table public.wiki_alert_scan_state enable row level security;
      revoke all on public.wiki_alert_scan_state from public, anon, authenticated;
      grant all on public.wiki_alert_scan_state to service_role;
      create table public.hub_alerts (
        id uuid primary key default gen_random_uuid(),
        created_at timestamptz not null default now(),
        kind text not null check (kind in (
          'page_slow',
          'snapshot_read_slow',
          'refresh_slow',
          'refresh_failed',
          'sync_failed',
          'sync_missed_cutoff'
        )),
        source_key text,
        department text,
        run_id uuid,
        duration_ms integer,
        message text not null,
        details jsonb not null default '{}'::jsonb,
        phoenix_date date not null
      );
      alter table public.hub_alerts enable row level security;
      revoke all on public.hub_alerts from public, anon, authenticated;
      grant select on public.hub_alerts to authenticated, service_role;
      grant insert on public.hub_alerts to service_role;
    `)
    const sql = fs.readFileSync(
      path.resolve(
        "supabase/migrations/202612040003_wiki_alert_scan_cursor.sql"
      ),
      "utf8"
    )
    await db.exec(sql)
  })

  afterAll(async () => {
    await db.close()
  })

  it("adds nullable cursor columns and clears the cursor when the page is deleted", async () => {
    const columns = await db.query<{
      column_name: string
      is_nullable: string
      column_default: string | null
    }>(`
      select column_name, is_nullable, column_default
      from information_schema.columns
      where table_schema = 'public' and table_name = 'wiki_alert_scan_state'
      order by column_name
    `)
    const byName = new Map(columns.rows.map((row) => [row.column_name, row]))
    for (const name of [
      "cursor_page_id",
      "cursor_updated_at",
      "pass_started_at",
      "pass_max_updated_at",
      "run_started_at",
    ]) {
      expect(byName.get(name)?.is_nullable).toBe("YES")
    }
    expect(byName.get("pass_full")?.column_default).toContain("false")
    expect(byName.get("pass_had_failure")?.column_default).toContain("false")

    const page = "11111111-1111-4111-8111-111111111111"
    await db.query("insert into public.wiki_nodes (id) values ($1)", [page])
    await db.query(
      `insert into public.wiki_alert_scan_state (singleton, cursor_page_id, cursor_updated_at, pass_started_at)
       values (true, $1, now(), now())`,
      [page]
    )
    await db.query("delete from public.wiki_nodes where id = $1", [page])
    const cursor = await db.query<{ cursor_page_id: string | null }>(
      "select cursor_page_id from public.wiki_alert_scan_state"
    )
    expect(cursor.rows[0]?.cursor_page_id).toBeNull()
  })

  it("lets service_role insert one alerts_scan_failed row per Phoenix day", async () => {
    const anon = await db.query<{ allowed: boolean }>(
      "select has_function_privilege('anon', 'app_private.insert_hub_alert(text, text, text, text, uuid, integer, jsonb)', 'execute') as allowed"
    )
    expect(anon.rows[0]?.allowed).toBe(false)
    const service = await db.query<{ allowed: boolean }>(
      "select has_function_privilege('service_role', 'app_private.insert_hub_alert(text, text, text, text, uuid, integer, jsonb)', 'execute') as allowed"
    )
    expect(service.rows[0]?.allowed).toBe(true)

    await db.exec("set role service_role")
    try {
      const first = await db.query<{ insert_hub_alert: string | null }>(
        `select app_private.insert_hub_alert(
           'alerts_scan_failed',
           'scan did not save',
           'wiki_alerts_scan',
           null,
           null,
           1200,
           '{}'::jsonb
         ) as insert_hub_alert`
      )
      const second = await db.query<{ insert_hub_alert: string | null }>(
        `select app_private.insert_hub_alert(
           'alerts_scan_failed',
           'scan did not save again',
           'wiki_alerts_scan',
           null,
           null,
           null,
           '{}'::jsonb
         ) as insert_hub_alert`
      )
      expect(first.rows[0]?.insert_hub_alert).toBeTruthy()
      expect(second.rows[0]?.insert_hub_alert).toBeNull()
    } finally {
      await db.exec("reset role")
    }
    const rows = await db.query<{ n: number }>(
      "select count(*)::int as n from public.hub_alerts where kind = 'alerts_scan_failed'"
    )
    expect(rows.rows[0]?.n).toBe(1)

    const definer = await db.query<{
      prosecdef: boolean
      proconfig: string[] | null
    }>(
      `select prosecdef, proconfig
       from pg_proc
       where proname = 'insert_hub_alert'
         and pronamespace = 'app_private'::regnamespace`
    )
    expect(definer.rows[0]?.prosecdef).toBe(true)
    expect(definer.rows[0]?.proconfig?.join(" ")).toContain("search_path=")
  })
})
