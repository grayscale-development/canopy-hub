import fs from "node:fs"
import path from "node:path"

import { PGlite } from "@electric-sql/pglite"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const signedInUser = "11111111-1111-4111-8111-111111111111"

let db: PGlite

function readRepoFile(...parts: string[]) {
  return fs.readFileSync(path.resolve(...parts), "utf8")
}

const previousViewSql = `
create or replace view data.canopy_production_last_12_months_previous as
with month_window as (
  select generate_series(
    date_trunc('month', current_date)::date - interval '11 months',
    date_trunc('month', current_date)::date,
    interval '1 month'
  )::date as month_start
),
aggregated as (
  select
    date_trunc('month', funded_date)::date as month_start,
    count(*)::integer as funded_count,
    coalesce(sum(coalesce(loan_amount, 0)), 0)::numeric as funded_volume
  from raw.production_data
  where funded_date is not null
    and funded_date >= (date_trunc('month', current_date)::date - interval '11 months')
    and funded_date < (date_trunc('month', current_date)::date + interval '1 month')
  group by 1
)
select
  to_char(month_window.month_start, 'YYYY-MM') as month_key,
  to_char(month_window.month_start, 'Mon YYYY') as label,
  coalesce(aggregated.funded_count, 0)::integer as funded_count,
  coalesce(aggregated.funded_volume, 0)::numeric as funded_volume
from month_window
left join aggregated using (month_start)
order by month_window.month_start asc;
`

async function asRole(role: string, user: string | null, sql: string) {
  await db.exec(
    `set role ${role}; select set_config('request.jwt.claim.sub', '${user ?? ""}', false); select set_config('request.jwt.claim.role', '${role}', false);`
  )
  try {
    return (await db.query(sql)).rows
  } finally {
    await db.exec("reset role")
  }
}

async function openCanopyFixture() {
  const next = new PGlite()
  await next.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create schema raw;
      create schema data;
      create schema app_private;
      create function auth.uid() returns uuid
      language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      create table raw.production_data (
        external_row_key text primary key,
        funded_date date,
        loan_amount numeric
      );
      insert into raw.production_data (external_row_key, funded_date, loan_amount) values
        (
          'window-start',
          (date_trunc('month', current_date)::date - interval '11 months')::date,
          100
        ),
        (
          'window-start-null-amount',
          (date_trunc('month', current_date)::date - interval '11 months')::date,
          null
        ),
        (
          'gap-neighbor',
          (date_trunc('month', current_date)::date - interval '2 months')::date,
          3
        ),
        (
          'current-first',
          date_trunc('month', current_date)::date,
          50.25
        ),
        (
          'current-last',
          (date_trunc('month', current_date)::date + interval '1 month' - interval '1 day')::date,
          10
        ),
        (
          'day-before-view',
          (date_trunc('month', current_date)::date - interval '11 months' - interval '1 day')::date,
          999
        ),
        (
          'month-13',
          (date_trunc('month', current_date)::date - interval '12 months')::date,
          7
        ),
        (
          'before-13',
          (date_trunc('month', current_date)::date - interval '12 months' - interval '1 day')::date,
          8
        ),
        (
          'next-month',
          (date_trunc('month', current_date)::date + interval '1 month')::date,
          11
        ),
        ('null-date', null, 5);
    `)
  await next.exec(previousViewSql)
  await next.exec(
    readRepoFile(
      "supabase/migrations",
      "202612040008_canopy_production_monthly.sql"
    )
  )
  await next.exec(`
      grant usage on schema auth, data, raw, app_private to anon, authenticated, service_role;
    `)
  return next
}

describe("canopy production monthly snapshot", () => {
  beforeAll(async () => {
    db = await openCanopyFixture()
  })

  afterAll(async () => {
    await db?.close()
  })

  it("matches the previous view, including zero months and the month boundary", async () => {
    const diffs = await db.query(
      `select
         coalesce(n.month_key, p.month_key) as month_key,
         n.label as new_label,
         p.label as old_label,
         n.funded_count as new_count,
         p.funded_count as old_count,
         n.funded_volume as new_volume,
         p.funded_volume as old_volume
       from data.canopy_production_last_12_months n
       full outer join data.canopy_production_last_12_months_previous p
         using (month_key)
       where n.month_key is distinct from p.month_key
          or n.label is distinct from p.label
          or n.funded_count is distinct from p.funded_count
          or n.funded_volume is distinct from p.funded_volume
       order by 1`
    )
    expect(diffs.rows).toEqual([])

    const rows = await db.query<{
      month_key: string
      label: string
      funded_count: number
      funded_volume: string
    }>(
      `select month_key, label, funded_count, funded_volume::text as funded_volume
       from data.canopy_production_last_12_months
       order by month_key`
    )
    expect(rows.rows).toHaveLength(12)
    expect(rows.rows.map((row) => row.month_key)).toEqual(
      [...rows.rows.map((row) => row.month_key)].sort()
    )

    const gap = await db.query<{ funded_count: number; funded_volume: string }>(
      `select funded_count, funded_volume::text as funded_volume
       from data.canopy_production_last_12_months
       where month_key = to_char(
         (date_trunc('month', current_date)::date - interval '1 month')::date,
         'YYYY-MM'
       )`
    )
    expect(gap.rows).toEqual([{ funded_count: 0, funded_volume: "0" }])

    const outside = await db.query<{ in_view: number; in_table: number }>(
      `select
         (
           select count(*)::int
           from data.canopy_production_last_12_months
           where month_key = to_char(
             (date_trunc('month', current_date)::date - interval '12 months')::date,
             'YYYY-MM'
           )
         ) as in_view,
         (
           select count(*)::int
           from data.canopy_production_monthly
           where month_start = (date_trunc('month', current_date)::date - interval '12 months')::date
         ) as in_table`
    )
    expect(outside.rows[0]).toEqual({ in_view: 0, in_table: 1 })

    const rollback = readRepoFile(
      "docs/canopy-production-monthly/ROLLBACK.sql"
    )
    expect(rollback).toContain(
      "funded_date >= (date_trunc('month', current_date)::date - interval '11 months')"
    )
    expect(rollback).toContain("drop table if exists data.canopy_production_monthly")
    expect(
      readRepoFile(
        "supabase/migrations",
        "202612040008_canopy_production_monthly.sql"
      )
    ).toContain("set_config('statement_timeout', '120s', true)")
  })

  it("refresh is idempotent", async () => {
    const before = await db.query(
      `select month_start::text, funded_count, funded_volume::text as funded_volume
       from data.canopy_production_monthly
       order by month_start`
    )
    await db.query(`select app_private.refresh_canopy_production_monthly()`)
    await db.query(`select data.refresh_canopy_production_monthly()`)
    const after = await db.query(
      `select month_start::text, funded_count, funded_volume::text as funded_volume
       from data.canopy_production_monthly
       order by month_start`
    )
    expect(after.rows).toEqual(before.rows)
    expect(before.rows.length).toBeGreaterThan(0)
  })

  it("shows a zero for a new month that is not in the snapshot yet", async () => {
    await db.exec(`
      delete from data.canopy_production_monthly
      where month_start = date_trunc('month', current_date)::date
    `)
    const current = await db.query<{
      n: number
      funded_count: number
      label: string
    }>(
      `select
         (select count(*)::int from data.canopy_production_last_12_months) as n,
         funded_count,
         label
       from data.canopy_production_last_12_months
       where month_key = to_char(date_trunc('month', current_date)::date, 'YYYY-MM')`
    )
    expect(current.rows[0]?.n).toBe(12)
    expect(current.rows[0]?.funded_count).toBe(0)
    expect(current.rows[0]?.label).toBe(
      (
        await db.query<{ label: string }>(
          `select to_char(date_trunc('month', current_date)::date, 'Mon YYYY') as label`
        )
      ).rows[0]?.label
    )
    await db.query(`select app_private.refresh_canopy_production_monthly()`)
    const restored = await db.query(
      `select month_key
       from data.canopy_production_last_12_months n
       full outer join data.canopy_production_last_12_months_previous p using (month_key)
       where n.funded_count is distinct from p.funded_count
          or n.funded_volume is distinct from p.funded_volume`
    )
    expect(restored.rows).toEqual([])
  })

  it("keeps the last good rows when a refresh fails", async () => {
    await db.exec(`
      update data.canopy_production_monthly
      set funded_count = -42, funded_volume = -42
      where month_start = (date_trunc('month', current_date)::date - interval '12 months')::date;
      create or replace function public.fail_canopy_snapshot_write()
      returns trigger
      language plpgsql
      as $fn$
      begin
        raise exception 'forced refresh failure';
      end;
      $fn$;
      create trigger fail_canopy_snapshot_write
      before insert or update or delete on data.canopy_production_monthly
      for each row execute function public.fail_canopy_snapshot_write();
    `)
    try {
      await expect(
        db.query(`select app_private.refresh_canopy_production_monthly()`)
      ).rejects.toThrow(/forced refresh failure/)
      const kept = await db.query<{ funded_count: number }>(
        `select funded_count
         from data.canopy_production_monthly
         where month_start = (date_trunc('month', current_date)::date - interval '12 months')::date`
      )
      expect(kept.rows[0]?.funded_count).toBe(-42)
    } finally {
      await db.exec(`
        drop trigger if exists fail_canopy_snapshot_write on data.canopy_production_monthly;
        drop function if exists public.fail_canopy_snapshot_write();
      `)
    }
    await db.query(`select app_private.refresh_canopy_production_monthly()`)
  })

  it("lets a signed-in user read and blocks anon, writes, and refresh", async () => {
    const viewRows = await asRole(
      "authenticated",
      signedInUser,
      "select count(*)::int as n from data.canopy_production_last_12_months"
    )
    expect(Number((viewRows[0] as { n: number }).n)).toBe(12)

    const tableRows = await asRole(
      "authenticated",
      signedInUser,
      "select count(*)::int as n from data.canopy_production_monthly"
    )
    expect(Number((tableRows[0] as { n: number }).n)).toBeGreaterThan(0)

    const signedInTotals = await asRole(
      "authenticated",
      signedInUser,
      "select coalesce(sum(funded_count), 0)::int as total from data.canopy_production_last_12_months"
    )
    expect(Number((signedInTotals[0] as { total: number }).total)).toBeGreaterThan(0)

    // The view still emits the 12-month window. RLS hides snapshot rows when
    // auth.uid() is null, so those months come back as zeros, not as totals.
    const hidden = await asRole(
      "authenticated",
      null,
      "select count(*)::int as n, coalesce(sum(funded_count), 0)::int as total from data.canopy_production_last_12_months"
    )
    expect(Number((hidden[0] as { n: number }).n)).toBe(12)
    expect(Number((hidden[0] as { total: number }).total)).toBe(0)

    const hiddenTable = await asRole(
      "authenticated",
      null,
      "select count(*)::int as n from data.canopy_production_monthly"
    )
    expect(Number((hiddenTable[0] as { n: number }).n)).toBe(0)

    await expect(
      asRole(
        "anon",
        null,
        "select count(*) from data.canopy_production_last_12_months"
      )
    ).rejects.toThrow(/permission denied/)

    await expect(
      asRole(
        "anon",
        null,
        "select count(*) from data.canopy_production_monthly"
      )
    ).rejects.toThrow(/permission denied/)

    await expect(
      asRole(
        "anon",
        null,
        "select data.refresh_canopy_production_monthly()"
      )
    ).rejects.toThrow(/permission denied/)

    await expect(
      asRole(
        "authenticated",
        signedInUser,
        "select data.refresh_canopy_production_monthly()"
      )
    ).rejects.toThrow(/permission denied/)

    await expect(
      asRole(
        "authenticated",
        signedInUser,
        "insert into data.canopy_production_monthly (month_start, funded_count, funded_volume, refreshed_at) values ('1999-01-01', 1, 1, now())"
      )
    ).rejects.toThrow(/permission denied/)

    await expect(
      asRole(
        "authenticated",
        signedInUser,
        "update data.canopy_production_monthly set funded_count = 0"
      )
    ).rejects.toThrow(/permission denied/)

    await expect(
      asRole(
        "authenticated",
        signedInUser,
        "delete from data.canopy_production_monthly"
      )
    ).rejects.toThrow(/permission denied/)

    const refreshed = await asRole(
      "service_role",
      null,
      "select data.refresh_canopy_production_monthly()"
    )
    expect(refreshed).toHaveLength(1)

    const privileges = await db.query<{
      anon_table: boolean
      anon_refresh: boolean
      authenticated_select: boolean
      authenticated_insert: boolean
      authenticated_update: boolean
      authenticated_delete: boolean
      authenticated_refresh: boolean
      service_refresh: boolean
      service_insert: boolean
      invoker: boolean
      definer: boolean
    }>(
      `select
         has_table_privilege('anon', 'data.canopy_production_monthly', 'select') as anon_table,
         has_function_privilege('anon', 'data.refresh_canopy_production_monthly()', 'execute') as anon_refresh,
         has_table_privilege('authenticated', 'data.canopy_production_monthly', 'select') as authenticated_select,
         has_table_privilege('authenticated', 'data.canopy_production_monthly', 'insert') as authenticated_insert,
         has_table_privilege('authenticated', 'data.canopy_production_monthly', 'update') as authenticated_update,
         has_table_privilege('authenticated', 'data.canopy_production_monthly', 'delete') as authenticated_delete,
         has_function_privilege('authenticated', 'data.refresh_canopy_production_monthly()', 'execute') as authenticated_refresh,
         has_function_privilege('service_role', 'app_private.refresh_canopy_production_monthly()', 'execute') as service_refresh,
         has_table_privilege('service_role', 'data.canopy_production_monthly', 'insert') as service_insert,
         (
           select 'security_invoker=true' = any(coalesce(c.reloptions, array[]::text[]))
           from pg_class c
           join pg_namespace n on n.oid = c.relnamespace
           where n.nspname = 'data' and c.relname = 'canopy_production_last_12_months'
         ) as invoker,
         (
           select p.prosecdef
           from pg_proc p
           join pg_namespace n on n.oid = p.pronamespace
           where n.nspname = 'app_private'
             and p.proname = 'refresh_canopy_production_monthly'
         ) as definer`
    )
    expect(privileges.rows[0]).toEqual({
      anon_table: false,
      anon_refresh: false,
      authenticated_select: true,
      authenticated_insert: false,
      authenticated_update: false,
      authenticated_delete: false,
      authenticated_refresh: false,
      service_refresh: true,
      service_insert: false,
      invoker: true,
      definer: true,
    })
  })

  it("sets search_path and refuses authenticated execute on the private refresh", async () => {
    const row = await db.query<{
      proconfig: string[] | null
      authenticated_execute: boolean
      service_execute: boolean
    }>(`
      select
        p.proconfig,
        has_function_privilege(
          'authenticated',
          'app_private.refresh_canopy_production_monthly()',
          'execute'
        ) as authenticated_execute,
        has_function_privilege(
          'service_role',
          'app_private.refresh_canopy_production_monthly()',
          'execute'
        ) as service_execute
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'app_private'
        and p.proname = 'refresh_canopy_production_monthly'
    `)
    expect(row.rows).toHaveLength(1)
    expect(row.rows[0]?.proconfig ?? []).toEqual(
      expect.arrayContaining([expect.stringContaining("search_path=")])
    )
    expect(row.rows[0]?.authenticated_execute).toBe(false)
    expect(row.rows[0]?.service_execute).toBe(true)
  })

  it("leaves twelve zero months when a successful refresh sees no funded rows", async () => {
    const empty = await openCanopyFixture()
    try {
      await empty.exec(`
        delete from raw.production_data;
        insert into raw.production_data (external_row_key, funded_date, loan_amount)
        values ('null-only', null, 5);
      `)
      await empty.query(`select app_private.refresh_canopy_production_monthly()`)
      const rows = await empty.query<{
        funded_count: number
        funded_volume: string
      }>(
        `select funded_count, funded_volume::text as funded_volume
         from data.canopy_production_last_12_months
         order by month_key`
      )
      expect(rows.rows).toHaveLength(12)
      expect(
        rows.rows.every((row) => row.funded_count === 0 && row.funded_volume === "0")
      ).toBe(true)
      const stored = await empty.query<{ n: number }>(
        `select count(*)::int as n from data.canopy_production_monthly`
      )
      expect(stored.rows[0]?.n).toBe(0)
    } finally {
      await empty.close()
    }
  })

  it("restores the old view when ROLLBACK.sql runs on a copy of the fixture", async () => {
    const copy = await openCanopyFixture()
    try {
      const live = await copy.query<{
        month_key: string
        label: string
        funded_count: number
        funded_volume: string
      }>(
        `select month_key, label, funded_count, funded_volume::text as funded_volume
         from data.canopy_production_last_12_months_previous
         order by month_key`
      )
      expect(live.rows).toHaveLength(12)

      const commentBefore = await copy.query<{ comment: string | null }>(
        `select obj_description('data.canopy_production_last_12_months'::regclass) as comment`
      )
      expect(commentBefore.rows[0]?.comment ?? "").toContain("raw.production_data")

      await copy.exec(readRepoFile("docs/canopy-production-monthly/ROLLBACK.sql"))

      const restored = await copy.query(
        `select month_key, label, funded_count, funded_volume::text as funded_volume
         from data.canopy_production_last_12_months
         order by month_key`
      )
      expect(restored.rows).toEqual(live.rows)

      const gone = await copy.query<{
        snapshot_table: string | null
        functions: number
        comment: string | null
      }>(`
        select
          to_regclass('data.canopy_production_monthly')::text as snapshot_table,
          (
            select count(*)::int
            from pg_proc p
            join pg_namespace n on n.oid = p.pronamespace
            where p.proname = 'refresh_canopy_production_monthly'
              and n.nspname in ('data', 'app_private')
          ) as functions,
          obj_description('data.canopy_production_last_12_months'::regclass) as comment
      `)
      expect(gone.rows[0]).toEqual({
        snapshot_table: null,
        functions: 0,
        comment: null,
      })
    } finally {
      await copy.close()
    }
  })
})
