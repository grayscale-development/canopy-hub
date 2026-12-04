import fs from "node:fs"
import path from "node:path"

import { PGlite } from "@electric-sql/pglite"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

let db: PGlite

function readRepo(relativePath: string) {
  return fs.readFileSync(path.resolve(relativePath), "utf8")
}

function legacyViewSql() {
  const source = readRepo(
    "supabase/migrations/202607270001_source_neutral_data_sync_refactor.sql"
  )
  const marker = "create or replace view data.employee_directory_rows as"
  const start = source.indexOf(marker)
  const end = source.indexOf(
    "create or replace view data.branches_directory_rows as",
    start
  )
  if (start < 0 || end < 0) {
    throw new Error("legacy employee directory view not found")
  }
  return source
    .slice(start, end)
    .replace(
      marker,
      "create or replace view data.employee_directory_rows_legacy as"
    )
}

function rollbackViewSql() {
  const source = readRepo("docs/employee-directory/ROLLBACK.sql")
  const marker = "create or replace view data.employee_directory_rows as"
  const start = source.indexOf(marker)
  const end = source.indexOf(
    "alter view data.employee_directory_rows",
    start
  )
  if (start < 0 || end < 0) {
    throw new Error("rollback employee directory view not found")
  }
  return source
    .slice(start, end)
    .replace(
      marker,
      "create or replace view data.employee_directory_rows_rollback as"
    )
}

const directoryColumns = `
  user_id, user_name, user_email, default_role, raw_payload,
  context_division_id, context_division_name, context_branch_id, context_branch_name
`

async function asRole<T extends object = Record<string, unknown>>(
  role: string,
  sql: string,
  user: string | null = null
) {
  await db.exec(
    `set role ${role}; select set_config('request.jwt.claim.sub', '${user ?? ""}', false); select set_config('request.jwt.claim.role', '${role}', false);`
  )
  try {
    return await db.query<T>(sql)
  } finally {
    await db.exec("reset role")
  }
}

async function diffCount(left: string, right: string) {
  const result = await db.query<{ diff: number }>(`
    select count(*)::integer as diff
    from (
      select ${directoryColumns} from ${left}
      except
      select ${directoryColumns} from ${right}
    ) compared
  `)
  return result.rows[0].diff
}

describe("employee latest context", () => {
  beforeAll(async () => {
    db = new PGlite()
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create schema raw;
      create schema data;
      create schema app_private;
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      create table raw.employees (
        external_row_key text primary key,
        user_id text,
        user_name text,
        user_email text,
        default_role text,
        raw_payload jsonb,
        last_synced_at timestamptz
      );
      create table raw.divisions (
        external_row_key text primary key,
        division_id text,
        division_name text,
        last_synced_at timestamptz
      );
      create table raw.branches (
        external_row_key text primary key,
        branch_id text,
        branch_name text,
        last_synced_at timestamptz
      );
      create table raw.production_data (
        external_row_key text primary key,
        division_id text,
        branch_id text,
        loan_officer_id text,
        processor_id text,
        underwriter_id text,
        closer_id text,
        funder_id text,
        funded_date date,
        closed_date date,
        last_synced_at timestamptz
      );
      insert into raw.divisions (external_row_key, division_id, division_name, last_synced_at) values
        ('d-old', 'D1', 'Old North', '2026-01-01'),
        ('d-new', ' D1 ', 'North Division', '2026-06-01'),
        ('d2', 'D2', 'South Division', '2026-01-01'),
        ('d-blank', '   ', 'Ignored Division', '2026-07-01');
      insert into raw.branches (external_row_key, branch_id, branch_name, last_synced_at) values
        ('b-old', 'B1', 'Old Branch', '2026-01-01'),
        ('b-new', 'B1', 'North Branch', '2026-06-01'),
        ('b2', 'B2', 'South Branch', '2026-01-01');
      insert into raw.employees (
        external_row_key, user_id, user_name, user_email, default_role, raw_payload, last_synced_at
      ) values
        ('e-ada-old', 'Ada', 'Ada Old', 'old@example.com', 'Assistant', '{"Mobile Phone":"000"}'::jsonb, '2026-01-01'),
        ('e-ada', ' Ada ', 'Ada Lovelace', 'ada@example.com', 'Processor', '{"Mobile Phone":"555-0100","Job Title":"Ignored When Role Set"}'::jsonb, '2026-06-01'),
        ('e-blank', '   ', 'Blank Id', null, null, null, '2026-06-01'),
        ('e-grace', 'Grace', 'Grace Hopper', null, null, '{"Job Title":"  ","Title":"Closer","Phone":555,"Mobile Phone":" 555-0199 ","Division ID":"D9"}'::jsonb, '2026-02-01'),
        ('e-tie', 'Tie', null, 'tie@example.com', 'Underwriter', null, '2026-02-01'),
        ('e-whit', 'Whit', 'Whit Field', 'whit@example.com', 'Processor', null, '2026-02-01'),
        ('e-num', 'Num', 'Num Phone', 'num@example.com', 'Closer', '{"Mobile Phone":555,"Phone Number":"555-0101"}'::jsonb, '2026-02-01'),
        ('e-nulls', 'Nulls', 'Null Context', 'nulls@example.com', 'Funder', null, '2026-02-01'),
        ('e-pad', 'Pad', 'Pad Trim', 'pad@example.com', null, jsonb_build_object(
          'Job Title', chr(10),
          'Title', 'Manager',
          'Mobile Phone', chr(160),
          'Phone', '555-0111'
        ), '2026-02-01');
      insert into raw.production_data (
        external_row_key, division_id, branch_id, loan_officer_id, processor_id,
        underwriter_id, closer_id, funder_id, funded_date, closed_date, last_synced_at
      ) values
        ('p1', 'D1', 'B1', 'Ada', null, null, null, null, '2026-01-15', null, '2026-01-16'),
        ('p2', 'D2', 'B2', 'Ada', 'Ada', null, null, null, '2026-06-15', null, '2026-06-16'),
        ('p3', ' D1 ', ' B1 ', null, '  Whit  ', null, null, null, null, null, '2026-03-01'),
        ('a-low', 'D1', 'B1', null, null, 'Tie', null, null, '2026-03-01', null, '2026-03-02'),
        ('b-high', 'D2', 'B2', null, null, null, null, 'Tie', '2026-03-01', null, '2026-03-02'),
        ('p-blank', 'D1', 'B1', '   ', null, null, '   ', null, '2026-04-01', null, '2026-04-02'),
        ('p-orphan', 'D1', 'B1', 'NotAnEmployee', null, null, null, null, '2026-05-01', null, '2026-05-02'),
        ('p-closed', 'D1', 'B1', 'Nulls', null, null, null, null, null, '2026-01-01', null),
        ('p-synced', 'D2', 'B2', 'Nulls', null, null, null, null, null, null, '2026-08-01');
    `)
    await db.exec(legacyViewSql())
    await db.exec(
      readRepo("supabase/migrations/202612040005_employee_latest_context.sql")
    )
    await db.exec(`
      grant usage on schema raw, data, app_private to anon, authenticated, service_role;
      grant select on raw.employees, raw.divisions, raw.branches, raw.production_data
        to authenticated, service_role;
    `)
    await db.exec(rollbackViewSql())
  })

  afterAll(async () => {
    await db?.close()
  })

  it("matches the previous view and the verbatim rollback view", async () => {
    expect(await diffCount("data.employee_directory_rows", "data.employee_directory_rows_legacy")).toBe(0)
    expect(await diffCount("data.employee_directory_rows_legacy", "data.employee_directory_rows")).toBe(0)
    expect(await diffCount("data.employee_directory_rows_legacy", "data.employee_directory_rows_rollback")).toBe(0)
    expect(await diffCount("data.employee_directory_rows_rollback", "data.employee_directory_rows_legacy")).toBe(0)
    const counts = await db.query<{
      current_rows: number
      legacy_rows: number
      cached_users: number
    }>(`
      select
        (select count(*)::integer from data.employee_directory_rows) as current_rows,
        (select count(*)::integer from data.employee_directory_rows_legacy) as legacy_rows,
        (select count(*)::integer from raw.employee_latest_context) as cached_users
    `)
    expect(counts.rows[0].current_rows).toBe(counts.rows[0].legacy_rows)
    expect(counts.rows[0].current_rows).toBeGreaterThan(0)
    expect(counts.rows[0].cached_users).toBeGreaterThan(0)
    const options = await db.query<{ reloptions: string[] | null }>(`
      select c.reloptions
      from pg_class c
      join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = 'data' and c.relname = 'employee_directory_rows'
    `)
    expect(options.rows[0].reloptions).toContain("security_invoker=true")
    const config = await db.query<{ proconfig: string[] | null }>(`
      select p.proconfig
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'app_private' and p.proname = 'refresh_employee_latest_context'
    `)
    expect(config.rows[0].proconfig).toEqual(
      expect.arrayContaining(['search_path=""', "work_mem=64MB"])
    )
  })

  it("refreshes idempotently and replaces changed context without truncating", async () => {
    const definition = await db.query<{ def: string }>(
      `select pg_get_functiondef('app_private.refresh_employee_latest_context()'::regprocedure) as def`
    )
    const body = String(definition.rows[0].def).toLowerCase()
    expect(body).not.toContain("truncate")
    expect(body).toContain("on conflict")
    expect(body).toContain("delete from raw.employee_latest_context")
    expect(body).toContain("pg_advisory_xact_lock")

    const before = await db.query<{
      user_id: string
      division_id: string | null
      branch_id: string | null
      context_ts: string | null
    }>(`
      select user_id, division_id, branch_id, context_ts
      from raw.employee_latest_context
      order by user_id
    `)
    await db.exec(`select app_private.refresh_employee_latest_context()`)
    const after = await db.query<{
      user_id: string
      division_id: string | null
      branch_id: string | null
      context_ts: string | null
    }>(`
      select user_id, division_id, branch_id, context_ts
      from raw.employee_latest_context
      order by user_id
    `)
    expect(after.rows).toEqual(before.rows)

    await db.exec("begin")
    try {
      await db.exec(`delete from raw.production_data where external_row_key in ('p2', 'p3')`)
      await db.exec(`select app_private.refresh_employee_latest_context()`)
      const cached = await db.query<{ count: number }>(
        `select count(*)::integer as count from raw.employee_latest_context`
      )
      expect(cached.rows[0].count).toBeGreaterThan(0)
      const whit = await db.query<{ count: number }>(
        `select count(*)::integer as count from raw.employee_latest_context where user_id = 'Whit'`
      )
      expect(whit.rows[0].count).toBe(0)
      expect(await diffCount("data.employee_directory_rows", "data.employee_directory_rows_legacy")).toBe(0)
      expect(await diffCount("data.employee_directory_rows_legacy", "data.employee_directory_rows")).toBe(0)
      const ada = await db.query<{
        context_division_id: string | null
        context_branch_id: string | null
      }>(
        `select context_division_id, context_branch_id from data.employee_directory_rows where user_id = 'Ada'`
      )
      expect(ada.rows[0]).toEqual({
        context_division_id: "D1",
        context_branch_id: "B1",
      })
    } finally {
      await db.exec("rollback")
    }

    await db.exec("begin")
    try {
      await db.exec("delete from raw.production_data")
      await db.exec("select app_private.refresh_employee_latest_context()")
      const cached = await db.query<{ count: number }>(
        `select count(*)::integer as count from raw.employee_latest_context`
      )
      expect(cached.rows[0].count).toBe(0)
      expect(
        await diffCount(
          "data.employee_directory_rows",
          "data.employee_directory_rows_legacy"
        )
      ).toBe(0)
      const employees = await db.query<{ count: number }>(
        `select count(*)::integer as count from data.employee_directory_rows`
      )
      expect(employees.rows[0].count).toBeGreaterThan(0)
    } finally {
      await db.exec("rollback")
    }
  })

  it("extracts only the payload strings the list still needs", async () => {
    const result = await db.query<{
      user_id: string
      fields: Record<string, string>
    }>(`
      select user_id, data.employee_directory_payload_fields(v) as fields
      from data.employee_directory_rows v
      where user_id in ('Grace', 'Num', 'Ada', 'Pad')
      order by user_id
    `)
    expect(result.rows).toEqual([
      {
        user_id: "Ada",
        fields: {
          job_title: "Ignored When Role Set",
          mobile_phone: "555-0100",
        },
      },
      {
        user_id: "Grace",
        fields: {
          job_title: "Closer",
          mobile_phone: "555-0199",
          division_id: "D9",
        },
      },
      {
        user_id: "Num",
        fields: {
          mobile_phone: "555-0101",
        },
      },
      {
        user_id: "Pad",
        fields: {
          job_title: "Manager",
          mobile_phone: "555-0111",
        },
      },
    ])

    const asAuthenticated = await asRole<{ fields: Record<string, string> }>(
      "authenticated",
      `select data.employee_directory_payload_fields(v) as fields
       from data.employee_directory_rows v
       where user_id = 'Pad'`,
      "11111111-1111-4111-8111-111111111111"
    )
    expect(asAuthenticated.rows[0].fields).toEqual({
      job_title: "Manager",
      mobile_phone: "555-0111",
    })
  })

  it("lets service_role refresh and blocks anon and authenticated writes", async () => {
    const privileges = await db.query<Record<string, boolean>>(`
      select
        has_function_privilege('anon', 'data.refresh_employee_latest_context()', 'execute') as anon_wrapper,
        has_function_privilege('authenticated', 'data.refresh_employee_latest_context()', 'execute') as auth_wrapper,
        has_function_privilege('service_role', 'data.refresh_employee_latest_context()', 'execute') as service_wrapper,
        has_function_privilege('anon', 'app_private.refresh_employee_latest_context()', 'execute') as anon_definer,
        has_function_privilege('authenticated', 'app_private.refresh_employee_latest_context()', 'execute') as auth_definer,
        has_function_privilege('service_role', 'app_private.refresh_employee_latest_context()', 'execute') as service_definer,
        has_table_privilege('anon', 'raw.employee_latest_context', 'select') as anon_select,
        has_table_privilege('anon', 'raw.employee_latest_context', 'insert') as anon_insert,
        has_table_privilege('authenticated', 'raw.employee_latest_context', 'select') as auth_select,
        has_table_privilege('authenticated', 'raw.employee_latest_context', 'insert') as auth_insert,
        has_table_privilege('authenticated', 'raw.employee_latest_context', 'update') as auth_update,
        has_table_privilege('authenticated', 'raw.employee_latest_context', 'delete') as auth_delete,
        has_table_privilege('anon', 'data.employee_directory_rows', 'select') as anon_view,
        has_table_privilege('authenticated', 'data.employee_directory_rows', 'select') as auth_view
    `)
    expect(privileges.rows[0]).toEqual({
      anon_wrapper: false,
      auth_wrapper: false,
      service_wrapper: true,
      anon_definer: false,
      auth_definer: false,
      service_definer: true,
      anon_select: false,
      anon_insert: false,
      auth_select: true,
      auth_insert: false,
      auth_update: false,
      auth_delete: false,
      anon_view: false,
      auth_view: true,
    })

    await expect(
      asRole(
        "authenticated",
        "insert into raw.employee_latest_context (user_id) values ('blocked')"
      )
    ).rejects.toThrow()
    await expect(
      asRole("anon", "select * from data.employee_directory_rows")
    ).rejects.toThrow()
    await expect(
      asRole("authenticated", "select data.refresh_employee_latest_context()")
    ).rejects.toThrow()

    const visible = await asRole<{ count: number }>(
      "authenticated",
      "select count(*)::integer as count from data.employee_directory_rows",
      "11111111-1111-4111-8111-111111111111"
    )
    expect(visible.rows[0].count).toBeGreaterThan(0)

    await asRole("service_role", "select data.refresh_employee_latest_context()")
    const stillThere = await db.query<{ count: number }>(
      `select count(*)::integer as count from raw.employee_latest_context`
    )
    expect(stillThere.rows[0].count).toBeGreaterThan(0)
  })

  it("clears the migration history row when the rollback script runs", async () => {
    await db.exec(`
      create schema if not exists supabase_migrations;
      create table if not exists supabase_migrations.schema_migrations (
        version text primary key
      );
      insert into supabase_migrations.schema_migrations (version)
      values ('202612040005')
      on conflict (version) do nothing;
    `)
    await db.exec(readRepo("docs/employee-directory/ROLLBACK.sql"))
    const history = await db.query<{ count: number }>(
      `select count(*)::integer as count
       from supabase_migrations.schema_migrations
       where version = '202612040005'`
    )
    expect(history.rows[0].count).toBe(0)
    const restored = await db.query<{ count: number }>(
      `select count(*)::integer as count from data.employee_directory_rows`
    )
    expect(restored.rows[0].count).toBeGreaterThan(0)
    const dropped = await db.query<{ present: string | null }>(
      `select to_regclass('raw.employee_latest_context')::text as present`
    )
    expect(dropped.rows[0].present).toBeNull()
  })
})
