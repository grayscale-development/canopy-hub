import fs from "node:fs"
import path from "node:path"

import { PGlite } from "@electric-sql/pglite"
import { afterAll, beforeAll, describe, expect, it } from "vitest"

const eventsUser = "11111111-1111-4111-8111-111111111111"
const settingsUser = "22222222-2222-4222-8222-222222222222"

let db: PGlite

function readMigration(name: string) {
  return fs.readFileSync(path.resolve("supabase/migrations", name), "utf8")
}

const eventsSignature =
  "text, text, date, date, text, text, integer, integer, date"

function previousEventsFunctionSql() {
  const source = readMigration(
    "202612030001_department_dashboard_snapshots.sql"
  )
  const marker =
    "create or replace function data.get_department_dashboard_events("
  const start = source.indexOf(marker)
  const end = source.indexOf("$function$;", start)
  if (start < 0 || end < 0) {
    throw new Error("previous events function not found")
  }
  return source
    .slice(start, end + "$function$;".length)
    .replace(
      marker,
      "create or replace function data.get_department_dashboard_events_previous("
    )
}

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

describe("department dashboard snapshots", () => {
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
      create table public.permissions (
        id uuid primary key default gen_random_uuid(),
        name text not null,
        code text not null unique
      );
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid;
      $$;
      create function auth.role() returns text language sql stable as $$
        select nullif(current_setting('request.jwt.claim.role', true), '');
      $$;
      create function app_private.user_has_permission_code(p_user_id uuid, p_code text)
      returns boolean language sql stable as $$
        select (
          p_user_id = '${eventsUser}'::uuid
          and p_code = 'department-dashboard.events.view'
        ) or (
          p_user_id = '${settingsUser}'::uuid
          and p_code = 'advanced-settings.access'
        );
      $$;
      create function public.user_has_permission_code(p_user_id uuid, p_code text)
      returns boolean language sql stable security invoker set search_path = '' as $$
        select app_private.user_has_permission_code(p_user_id, p_code);
      $$;
      create table public.source_configs (
        id uuid primary key default gen_random_uuid(),
        source_key text not null unique,
        source_type text not null,
        description text,
        config jsonb not null,
        target_table text not null unique,
        is_enabled boolean not null default true,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create table raw.retention_policies (
        policy_key text primary key,
        target_table regclass not null,
        date_column name not null,
        retention_interval interval not null,
        batch_size integer not null default 10000,
        is_enabled boolean not null default true,
        description text,
        created_at timestamptz not null default now(),
        updated_at timestamptz not null default now()
      );
      create table raw.row_ingest_log (
        external_row_key text not null,
        action text not null
      );
      create table raw.sync_runs (
        id uuid primary key default gen_random_uuid(),
        source_key text,
        status text,
        completed_at timestamptz,
        created_at timestamptz not null default now()
      );
      create table raw.employees (
        external_row_key text primary key,
        user_id text,
        user_name text,
        last_synced_at timestamptz
      );
      create table raw.processing_assistant_orgs (
        external_row_key text primary key,
        org_id text,
        org_name text,
        last_synced_at timestamptz
      );
      create table raw.underwriting_orgs (
        external_row_key text primary key,
        org_id text,
        org_name text,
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
        loan_number text,
        branch_id text,
        last_synced_at timestamptz
      );
    `)
    for (const migration of [
      "202610300003_department_event_dashboards.sql",
      "202610300004_department_dashboard_metric_fixes.sql",
      "202610300005_department_org_id_fallback.sql",
      "202611020001_department_dashboard_processing_points_and_stable_keys.sql",
      "202611020002_department_dashboard_employee_filter_perf.sql",
      "202611030001_underwriting_workdays.sql",
      "202611030003_underwriting_workdays_on_funded.sql",
      "202611030004_underwriting_initial_review_workdays_on_funded.sql",
      "202611050001_department_dashboard_events_view_permission.sql",
      "202611240005_department_dashboard_io.sql",
      "202612030001_department_dashboard_snapshots.sql",
      "202612030002_ingest_hash_and_log_prune.sql",
      "202612040002_department_events_definer.sql",
    ]) {
      await db.exec(readMigration(migration))
    }
    const pruneCommitMigration = readMigration(
      "202612050001_row_ingest_log_prune_commit.sql"
    )
    await db.exec(pruneCommitMigration)
    await db.exec(pruneCommitMigration)
    await db.exec(`
      alter table raw.row_ingest_log add column if not exists id uuid default gen_random_uuid();
      alter table raw.row_ingest_log add column if not exists created_at timestamptz not null default now();
      alter table raw.production_data add column if not exists source_record_hash text;
      grant usage on schema auth, data, raw, app_private to authenticated, service_role;
      grant select on raw.processing_events, raw.underwriting_events, raw.production_data,
        raw.branches, raw.employees, raw.processing_assistant_orgs, raw.underwriting_orgs
        to authenticated, service_role;
      insert into raw.employees (external_row_key, user_id, user_name, last_synced_at) values
        ('e1', 'E1', 'Ada Processor', now()),
        ('w1', 'W1', 'Uma Underwriter', now());
      insert into raw.processing_assistant_orgs (external_row_key, org_id, org_name, last_synced_at) values
        ('pa1', 'PA1', 'Org One', now());
      insert into raw.underwriting_orgs (external_row_key, org_id, org_name, last_synced_at) values
        ('uw1', 'UW1', 'UW Org', now());
      insert into raw.branches (external_row_key, branch_id, branch_name, last_synced_at) values
        ('b1', 'B1', 'North', now());
      insert into raw.production_data (external_row_key, loan_number, branch_id, last_synced_at, source_record_hash) values
        ('p1', 'LN1', 'B1', now(), 'hash-1'),
        ('u1', 'U1', 'B1', now(), 'hash-2');
      insert into raw.processing_events (
        external_row_key, app_id, organization_name, organization_id, employee_id, employee_name,
        event, event_date, points, processing_net_workdays, docs_to_closing, is_closing_funding_rush,
        raw_payload, source_record_hash
      ) values (
        'pe1', 'LN1', 'Org One', 'PA1', 'E1', 'Ada Raw', 'Funded',
        (timezone('America/Denver', now()))::date,
        2, 5, 3, false, '{}'::jsonb, 'h'
      );
      insert into raw.underwriting_events (
        external_row_key, app_id, organization_name, organization_id, employee_id, employee_name,
        event, event_date, points, is_bad_loan, raw_payload, source_record_hash
      ) values (
        'ue1', 'U1', 'UW Org', 'UW1', 'W1', 'Uma Raw', 'Funded',
        (timezone('America/Denver', now()))::date,
        1, false, '{}'::jsonb, 'h'
      );
      insert into raw.retention_policies (
        policy_key, target_table, date_column, retention_interval, batch_size, is_enabled
      ) values (
        'row_ingest_log_90d', 'raw.row_ingest_log', 'created_at', interval '14 days', 2000, true
      );
    `)
  }, 120_000)

  afterAll(async () => {
    await db?.close()
  })

  it("stores a payload equal to get_department_dashboard for both departments", async () => {
    const ref = await db.query<{ ref: string }>(
      `select (timezone('America/Denver', now()))::date::text as ref`
    )
    const referenceDate = ref.rows[0]?.ref
    expect(referenceDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    await db.query(
      `select app_private.refresh_department_dashboard_snapshots('processing', null)`
    )
    await db.query(
      `select app_private.refresh_department_dashboard_snapshots('underwriting', null)`
    )

    const mismatches = await db.query<{
      department: string
      branch_id: string
      org_id: string
      event_month: string | null
    }>(
      `select department, branch_id, org_id, event_month::text
       from raw.department_dashboard_snapshots snapshot
       where snapshot.payload is distinct from data.get_department_dashboard(
         snapshot.department,
         nullif(snapshot.branch_id, ''),
         snapshot.event_month,
         null,
         null,
         nullif(snapshot.org_id, ''),
         0,
         0,
         $1::date
       )`,
      [referenceDate]
    )
    expect(mismatches.rows).toEqual([])

    const keys = await db.query<{
      department: string
      branch_id: string
      org_id: string
      event_month: string | null
    }>(
      `select department, branch_id, org_id, event_month::text
       from raw.department_dashboard_snapshots
       order by department, branch_id, org_id, event_month`
    )
    const month = `${referenceDate.slice(0, 7)}-01`
    expect(keys.rows).toEqual(
      expect.arrayContaining([
        {
          department: "processing",
          branch_id: "",
          org_id: "",
          event_month: null,
        },
        {
          department: "processing",
          branch_id: "B1",
          org_id: "",
          event_month: null,
        },
        {
          department: "processing",
          branch_id: "",
          org_id: "PA1",
          event_month: null,
        },
        {
          department: "processing",
          branch_id: "",
          org_id: "",
          event_month: month,
        },
        {
          department: "underwriting",
          branch_id: "",
          org_id: "",
          event_month: null,
        },
        {
          department: "underwriting",
          branch_id: "B1",
          org_id: "",
          event_month: null,
        },
        {
          department: "underwriting",
          branch_id: "",
          org_id: "UW1",
          event_month: null,
        },
        {
          department: "underwriting",
          branch_id: "",
          org_id: "",
          event_month: month,
        },
      ])
    )

    const index = await db.query<{ indexname: string }>(
      `select indexname from pg_indexes
       where schemaname = 'raw' and indexname = 'idx_raw_processing_events_event_date_cover'`
    )
    expect(index.rows).toHaveLength(1)
  }, 60_000)

  it("keeps the previous payload when a later refresh fails", async () => {
    await db.exec(`
      update raw.department_dashboard_snapshots
      set payload = '{"marker": true}'::jsonb
      where department = 'processing' and branch_id = 'B1' and org_id = '' and event_month is null
    `)
    await db.exec(`
      create or replace function data.get_department_dashboard(
        p_department text,
        p_branch_id text default null,
        p_event_month date default null,
        p_event_week date default null,
        p_event text default null,
        p_org_id text default null,
        p_event_limit integer default 100,
        p_event_offset integer default 0,
        p_reference_date date default current_date
      ) returns jsonb
      language plpgsql
      as $fn$
      begin
        if coalesce(p_branch_id, '') = 'B1' then
          raise exception 'forced branch failure';
        end if;
        return jsonb_build_object(
          'department', p_department,
          'filters', jsonb_build_object(
            'branches', jsonb_build_array(jsonb_build_object('id', 'B1', 'label', 'North')),
            'orgs', '[]'::jsonb,
            'months', '[]'::jsonb
          )
        );
      end;
      $fn$;
    `)

    const result = await db.query<{ built: number; failed: number }>(
      `select (result->>'built')::int as built,
              (result->>'failed')::int as failed
       from (
         select app_private.refresh_department_dashboard_snapshots('processing', null) as result
       ) refresh`
    )
    expect(result.rows[0]?.failed).toBeGreaterThan(0)

    const kept = await db.query<{ payload: { marker?: boolean } }>(
      `select payload from raw.department_dashboard_snapshots
       where department = 'processing' and branch_id = 'B1' and org_id = '' and event_month is null`
    )
    expect(kept.rows[0]?.payload).toEqual({ marker: true })

    const alerts = await db.query<{ kind: string }>(
      `select kind from public.hub_alerts where kind = 'refresh_failed'`
    )
    expect(alerts.rows.length).toBeGreaterThan(0)

    const source = await db.query<{ prosrc: string }>(
      `select prosrc from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where n.nspname = 'app_private'
         and p.proname = 'refresh_department_dashboard_snapshots'`
    )
    expect(source.rows[0]?.prosrc).toContain("v_duration_ms > 600000")
    expect(source.rows[0]?.prosrc).not.toContain("v_duration_ms > 120000")
    expect(source.rows[0]?.prosrc).not.toContain("v_duration_ms > 3000")

    await db.query(
      `select app_private.insert_hub_alert(
         'refresh_failed',
         'again',
         null,
         'processing',
         null,
         null,
         '{}'::jsonb
       )`
    )
    const failed = await db.query<{ n: number }>(
      `select count(*)::int as n from public.hub_alerts where kind = 'refresh_failed'`
    )
    expect(failed.rows[0]?.n).toBe(alerts.rows.length)
  })

  it("lets a signed-in user read snapshots and blocks refresh and anon", async () => {
    const visible = await asRole(
      "authenticated",
      eventsUser,
      "select count(*)::int as n from data.department_dashboard_snapshots"
    )
    expect(Number((visible[0] as { n: number }).n)).toBeGreaterThan(0)

    const hidden = await asRole(
      "authenticated",
      null,
      "select count(*)::int as n from data.department_dashboard_snapshots"
    )
    expect(Number((hidden[0] as { n: number }).n)).toBe(0)

    await expect(
      asRole(
        "anon",
        null,
        "select count(*) from data.department_dashboard_snapshots"
      )
    ).rejects.toThrow(/permission denied/)

    await expect(
      asRole(
        "authenticated",
        eventsUser,
        "select data.refresh_department_dashboard_snapshots('processing', null)"
      )
    ).rejects.toThrow(/permission denied/)

    const privileges = await db.query<{
      authenticated: boolean
      service_role: boolean
    }>(
      `select
         has_function_privilege('authenticated', 'data.refresh_department_dashboard_snapshots(text, uuid)', 'execute') as authenticated,
         has_function_privilege('service_role', 'data.refresh_department_dashboard_snapshots(text, uuid)', 'execute') as service_role`
    )
    expect(privileges.rows[0]).toEqual({
      authenticated: false,
      service_role: true,
    })

    const defaultPrivileges = await db.query<{
      authenticated: boolean
      service_role: boolean
    }>(
      `select
         has_function_privilege('authenticated', 'data.refresh_department_dashboard_snapshot_default(text, uuid)', 'execute') as authenticated,
         has_function_privilege('service_role', 'data.refresh_department_dashboard_snapshot_default(text, uuid)', 'execute') as service_role`
    )
    expect(defaultPrivileges.rows[0]).toEqual({
      authenticated: false,
      service_role: true,
    })
    expect(
      readMigration("202612030001_department_dashboard_snapshots.sql")
    ).toContain("set local statement_timeout = '15min'")

    const inner = await db.query<{
      authenticated: boolean
      service_role: boolean
    }>(
      `select
         has_function_privilege('authenticated', 'app_private.refresh_department_dashboard_snapshots(text, uuid)', 'execute') as authenticated,
         has_function_privilege('service_role', 'app_private.refresh_department_dashboard_snapshots(text, uuid)', 'execute') as service_role`
    )
    expect(inner.rows[0]).toEqual({
      authenticated: false,
      service_role: true,
    })
  })

  it("gates event rows on department-dashboard.events.view", async () => {
    await db.query(
      `select app_private.insert_hub_alert(
         'sync_failed',
         'production sync failed',
         'production_data',
         null,
         '33333333-3333-4333-8333-333333333333'::uuid,
         null,
         '{}'::jsonb
       )`
    )

    const denied = await asRole(
      "authenticated",
      settingsUser,
      `select data.get_department_dashboard_events('processing', null, null, null, null, null, 100, 0, (timezone('America/Denver', now()))::date) as payload`
    )
    expect(denied[0]).toMatchObject({
      payload: { total: 0, limit: 0, offset: 0, rows: [] },
    })

    const allowed = await asRole(
      "authenticated",
      eventsUser,
      `select data.get_department_dashboard_events('processing', null, null, null, null, null, 100, 0, (timezone('America/Denver', now()))::date) as payload`
    )
    const payload = (
      allowed[0] as { payload: { total: number; rows: unknown[] } }
    ).payload
    expect(payload.total).toBeGreaterThan(0)
    expect(payload.rows.length).toBeGreaterThan(0)

    const settingsDenied = await asRole(
      "authenticated",
      eventsUser,
      "select count(*)::int as n from public.hub_alerts"
    )
    expect(Number((settingsDenied[0] as { n: number }).n)).toBe(0)

    const settingsAllowed = await asRole(
      "authenticated",
      settingsUser,
      "select count(*)::int as n from public.hub_alerts"
    )
    expect(Number((settingsAllowed[0] as { n: number }).n)).toBeGreaterThan(0)
  })

  it("runs the event list as definer and matches the previous output", async () => {
    const rights = await db.query<{
      nspname: string
      prosecdef: boolean
    }>(
      `select n.nspname, p.prosecdef
       from pg_proc p
       join pg_namespace n on n.oid = p.pronamespace
       where p.proname = 'get_department_dashboard_events'
       order by n.nspname`
    )
    expect(rights.rows).toEqual([
      { nspname: "app_private", prosecdef: true },
      { nspname: "data", prosecdef: false },
    ])

    const privileges = await db.query<{
      data_anon: boolean
      data_authenticated: boolean
      data_service: boolean
      private_public: boolean
      private_anon: boolean
      private_authenticated: boolean
      private_service: boolean
    }>(
      `select
         has_function_privilege('anon', 'data.get_department_dashboard_events(${eventsSignature})', 'execute') as data_anon,
         has_function_privilege('authenticated', 'data.get_department_dashboard_events(${eventsSignature})', 'execute') as data_authenticated,
         has_function_privilege('service_role', 'data.get_department_dashboard_events(${eventsSignature})', 'execute') as data_service,
         has_function_privilege('public', 'app_private.get_department_dashboard_events(${eventsSignature})', 'execute') as private_public,
         has_function_privilege('anon', 'app_private.get_department_dashboard_events(${eventsSignature})', 'execute') as private_anon,
         has_function_privilege('authenticated', 'app_private.get_department_dashboard_events(${eventsSignature})', 'execute') as private_authenticated,
         has_function_privilege('service_role', 'app_private.get_department_dashboard_events(${eventsSignature})', 'execute') as private_service`
    )
    expect(privileges.rows[0]).toEqual({
      data_anon: false,
      data_authenticated: true,
      data_service: true,
      private_public: false,
      private_anon: false,
      private_authenticated: true,
      private_service: true,
    })

    await expect(
      asRole(
        "anon",
        null,
        `select data.get_department_dashboard_events('processing', null, null, null, null, null, 100, 0, (timezone('America/Denver', now()))::date)`
      )
    ).rejects.toThrow(/permission denied/)

    await expect(
      asRole(
        "anon",
        null,
        `select app_private.get_department_dashboard_events('processing', null, null, null, null, null, 100, 0, (timezone('America/Denver', now()))::date)`
      )
    ).rejects.toThrow(/permission denied/)

    const directDenied = await asRole(
      "authenticated",
      settingsUser,
      `select app_private.get_department_dashboard_events('underwriting', null, null, null, null, null, 100, 0, (timezone('America/Denver', now()))::date) as payload`
    )
    expect(directDenied[0]).toMatchObject({
      payload: { total: 0, limit: 0, offset: 0, rows: [] },
    })

    await db.exec(previousEventsFunctionSql())
    await db.exec(
      `grant execute on function data.get_department_dashboard_events_previous(${eventsSignature}) to authenticated`
    )

    const dates = await db.query<{ ref: string; month: string; week: string }>(
      `select
         (timezone('America/Denver', now()))::date::text as ref,
         date_trunc('month', (timezone('America/Denver', now()))::date)::date::text as month,
         date_trunc('week', (timezone('America/Denver', now()))::date)::date::text as week`
    )
    const ref = dates.rows[0]?.ref
    const month = dates.rows[0]?.month
    const week = dates.rows[0]?.week
    expect(ref).toMatch(/^\d{4}-\d{2}-\d{2}$/)

    const filters: Array<
      [
        string,
        string | null,
        string | null,
        string | null,
        string | null,
        string | null,
      ]
    > = [
      ["processing", null, null, null, null, null],
      ["processing", "B1", null, null, null, null],
      ["processing", null, null, null, null, "PA1"],
      ["processing", null, month ?? null, null, null, null],
      ["processing", null, null, week ?? null, null, null],
      ["processing", null, null, null, "Funded", null],
      ["underwriting", null, null, null, null, null],
      ["underwriting", "B1", null, null, null, null],
      ["underwriting", null, null, null, null, "UW1"],
      ["underwriting", null, month ?? null, null, null, null],
      ["underwriting", null, null, week ?? null, null, null],
      ["underwriting", null, null, null, "Funded", null],
    ]

    for (const [
      department,
      branch,
      eventMonth,
      eventWeek,
      event,
      org,
    ] of filters) {
      await db.exec(
        `set role authenticated; select set_config('request.jwt.claim.sub', '${eventsUser}', false); select set_config('request.jwt.claim.role', 'authenticated', false);`
      )
      try {
        const previous = await db.query(
          `select data.get_department_dashboard_events_previous($1, $2, $3::date, $4::date, $5, $6, 100, 0, $7::date) as payload`,
          [department, branch, eventMonth, eventWeek, event, org, ref]
        )
        const current = await db.query(
          `select data.get_department_dashboard_events($1, $2, $3::date, $4::date, $5, $6, 100, 0, $7::date) as payload`,
          [department, branch, eventMonth, eventWeek, event, org, ref]
        )
        expect(current.rows[0]).toEqual(previous.rows[0])
        expect(
          (current.rows[0] as { payload: { total: number } }).payload.total
        ).toBeGreaterThan(0)
      } finally {
        await db.exec("reset role")
      }
    }
  })

  it("leaves ingest-log cleanup to the prune using the disabled policy interval", async () => {
    await db.exec(`
      create table raw.retention_cleanup_runs (
        id uuid primary key default gen_random_uuid(),
        dry_run boolean not null default false,
        status text not null,
        completed_at timestamptz,
        deleted_total integer not null default 0,
        details jsonb not null default '[]'::jsonb,
        error_message text
      );
      update raw.retention_policies set retention_interval = interval '10 days'
      where policy_key = 'row_ingest_log_90d';
      insert into raw.row_ingest_log (external_row_key, action, created_at) values
        ('single-owner-old', 'inserted', now() - interval '12 days'),
        ('single-owner-new', 'inserted', now() - interval '8 days');
    `)

    const retentionMigration = readMigration(
      "202610300001_row_ingest_log_retention_cleanup.sql"
    )
    const start = retentionMigration.indexOf(
      "create or replace function raw.run_retention_cleanup("
    )
    const end = retentionMigration.indexOf("$retention$;", start)
    if (start < 0 || end < 0) throw new Error("retention function not found")
    await db.exec(retentionMigration.slice(start, end + "$retention$;".length))

    const policies = () =>
      db.query<{ policy_key: string; is_enabled: boolean; row: unknown }>(`
        select policy_key, is_enabled, to_jsonb(p) as row
        from raw.retention_policies p order by policy_key
      `)
    const before = (await policies()).rows
    const otherPolicies = before.filter(
      (policy) => policy.policy_key !== "row_ingest_log_90d"
    )
    expect(otherPolicies.length).toBeGreaterThan(0)
    expect(otherPolicies.every((policy) => policy.is_enabled)).toBe(true)

    const migration = readMigration(
      "202612060001_row_ingest_log_single_owner.sql"
    )
    await db.exec(migration)
    const once = (await policies()).rows
    expect(
      once.filter((policy) => policy.policy_key !== "row_ingest_log_90d")
    ).toEqual(otherPolicies)
    expect(
      once.find((policy) => policy.policy_key === "row_ingest_log_90d")
    ).toMatchObject({ is_enabled: false })
    await db.exec(migration)
    expect((await policies()).rows).toEqual(once)

    const cleanup = await db.query<{ policy_key: string }>(
      "select policy_key from raw.run_retention_cleanup(false, null, 2000000)"
    )
    expect(cleanup.rows.map((row) => row.policy_key).sort()).toEqual(
      otherPolicies.map((policy) => policy.policy_key).sort()
    )
    const runs = await db.query<{
      status: string
      details: Array<{ policy_key: string }>
    }>("select status, details from raw.retention_cleanup_runs")
    expect(runs.rows[0]?.status).toBe("success")
    expect(
      runs.rows[0]?.details.map((detail) => detail.policy_key).sort()
    ).toEqual(otherPolicies.map((policy) => policy.policy_key).sort())
    const logRows = () =>
      db.query<{ external_row_key: string }>(`
        select external_row_key from raw.row_ingest_log
        where external_row_key like 'single-owner-%' order by external_row_key
      `)
    expect((await logRows()).rows.map((row) => row.external_row_key)).toEqual([
      "single-owner-new",
      "single-owner-old",
    ])

    const pruned = await db.query<{ n: number }>(
      "select raw.prune_row_ingest_log_batch(2000) as n"
    )
    expect(pruned.rows[0]?.n).toBe(1)
    expect((await logRows()).rows.map((row) => row.external_row_key)).toEqual([
      "single-owner-new",
    ])

    await db.exec(`
      delete from raw.row_ingest_log where external_row_key = 'single-owner-new';
      update raw.retention_policies set is_enabled = true, retention_interval = interval '14 days'
      where policy_key = 'row_ingest_log_90d';
    `)
  })

  it("prunes old ingest rows in batches and loads hashes by primary key", async () => {
    await db.exec(`
      insert into raw.row_ingest_log (external_row_key, action, created_at) values
        ('old-a', 'inserted', now() - interval '40 days'),
        ('old-b', 'updated', now() - interval '30 days'),
        ('old-c', 'failed', now() - interval '20 days'),
        ('new-d', 'skipped', now());
    `)
    const first = await db.query<{ n: number }>(
      `select raw.prune_row_ingest_log_batch(2) as n`
    )
    expect(first.rows[0]?.n).toBe(2)
    const second = await db.query<{ n: number }>(
      `select raw.prune_row_ingest_log_batch(2) as n`
    )
    expect(second.rows[0]?.n).toBe(1)
    const left = await db.query<{ external_row_key: string }>(
      `select external_row_key from raw.row_ingest_log order by external_row_key`
    )
    expect(left.rows.map((row) => row.external_row_key)).toEqual(["new-d"])

    const hashes = await db.query<{
      external_row_key: string
      source_record_hash: string
    }>(
      `select * from raw.load_source_record_hashes('production_data', array['p1', 'missing'])`
    )
    expect(hashes.rows).toEqual([
      { external_row_key: "p1", source_record_hash: "hash-1" },
    ])

    await expect(
      db.query(
        `select * from raw.load_source_record_hashes('not_a_table', array['x'])`
      )
    ).rejects.toThrow(/Unsupported target table/)

    const hashFn = await db.query<{ prosrc: string }>(`
      select p.prosrc
      from pg_proc p
      join pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'app_private'
        and p.proname = 'load_source_record_hashes'
    `)
    const hashSrc = hashFn.rows[0]?.prosrc ?? ""
    expect(hashSrc).toContain("enable_seqscan")
    expect(hashSrc).toContain("unnest")
    expect(hashSrc).not.toMatch(/perform set_config\('statement_timeout'/)

    await expect(
      db.query(
        `select * from raw.load_source_record_hashes(
           'production_data',
           (select array_agg(g::text) from generate_series(1, 501) g)
         )`
      )
    ).rejects.toThrow(/at most 500 keys/)

    const hour = await db.query<{ hour: number }>(
      `select extract(hour from (now() at time zone 'America/Phoenix'))::int as hour`
    )
    const raised = await db.query<{ n: number }>(
      `select app_private.raise_dashboard_sync_cutoff_alerts() as n`
    )
    if (hour.rows[0]?.hour === 9) {
      expect(raised.rows[0]?.n).toBeGreaterThan(0)
    } else {
      expect(raised.rows[0]?.n).toBe(0)
    }
  })

  it("calls committed ingest-log prune procedures without a search_path setting", async () => {
    await db.exec(`
      create schema prune_test;
      create procedure prune_test.with_search_path_commit()
      language plpgsql
      set search_path = ''
      as $procedure$
      begin
        commit;
      end;
      $procedure$;
    `)
    try {
      await expect(
        db.exec("call prune_test.with_search_path_commit()")
      ).rejects.toThrow(/invalid transaction termination/)
    } finally {
      await db.exec(
        "drop procedure prune_test.with_search_path_commit(); drop schema prune_test;"
      )
    }

    await db.exec(`
      insert into raw.row_ingest_log (external_row_key, action, created_at) values
        ('procedure-old-a', 'inserted', now() - interval '40 days'),
        ('procedure-old-b', 'updated', now() - interval '30 days'),
        ('procedure-old-c', 'failed', now() - interval '20 days'),
        ('procedure-new', 'skipped', now());
    `)
    await db.exec("call raw.prune_row_ingest_log_batches(2, 10)")
    const afterBatches = await db.query<{ external_row_key: string }>(`
      select external_row_key
      from raw.row_ingest_log
      where external_row_key like 'procedure-%'
      order by external_row_key
    `)
    expect(afterBatches.rows.map((row) => row.external_row_key)).toEqual([
      "procedure-new",
    ])

    await db.exec(`
      insert into raw.row_ingest_log (external_row_key, action, created_at) values
        ('procedure-cap-a', 'inserted', now() - interval '40 days'),
        ('procedure-cap-b', 'updated', now() - interval '30 days');
    `)
    await db.exec("call raw.prune_row_ingest_log_batches(1, 1)")
    const capped = await db.query<{ n: number }>(`
      select count(*)::integer as n
      from raw.row_ingest_log
      where external_row_key like 'procedure-cap-%'
    `)
    expect(capped.rows[0]?.n).toBe(1)

    await db.exec("call raw.prune_row_ingest_log(2000, 100)")
    const newRows = await db.query<{ external_row_key: string }>(`
      select external_row_key
      from raw.row_ingest_log
      where external_row_key = 'procedure-new'
    `)
    expect(newRows.rows.map((row) => row.external_row_key)).toEqual([
      "procedure-new",
    ])

    await db.exec(`
      delete from raw.retention_policies
      where policy_key = 'row_ingest_log_90d';
      insert into raw.row_ingest_log (external_row_key, action, created_at) values
        ('procedure-fallback-old', 'inserted', now() - interval '15 days'),
        ('procedure-fallback-new', 'inserted', now() - interval '13 days');
    `)
    await db.exec("call raw.prune_row_ingest_log_batches(500, 1)")
    const fallback = await db.query<{ external_row_key: string }>(`
      select external_row_key
      from raw.row_ingest_log
      where external_row_key like 'procedure-fallback-%'
      order by external_row_key
    `)
    expect(fallback.rows.map((row) => row.external_row_key)).toEqual([
      "procedure-fallback-new",
    ])

    const procedures = await db.query<{
      proname: string
      proconfig: string[] | null
      prosecdef: boolean
      prokind: string
      anon: boolean
      authenticated: boolean
      service_role: boolean
    }>(`
      select
        p.proname,
        p.proconfig,
        p.prosecdef,
        p.prokind,
        has_function_privilege('anon', p.oid, 'execute') as anon,
        has_function_privilege('authenticated', p.oid, 'execute') as authenticated,
        has_function_privilege('service_role', p.oid, 'execute') as service_role
      from pg_catalog.pg_proc p
      join pg_catalog.pg_namespace n on n.oid = p.pronamespace
      where n.nspname = 'raw'
        and p.proname in ('prune_row_ingest_log', 'prune_row_ingest_log_batches')
      order by p.proname
    `)
    expect(procedures.rows).toEqual([
      {
        proname: "prune_row_ingest_log",
        proconfig: null,
        prosecdef: false,
        prokind: "p",
        anon: false,
        authenticated: false,
        service_role: true,
      },
      {
        proname: "prune_row_ingest_log_batches",
        proconfig: null,
        prosecdef: false,
        prokind: "p",
        anon: false,
        authenticated: false,
        service_role: true,
      },
    ])
  })
})
