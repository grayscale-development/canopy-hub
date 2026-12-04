-- Cache the latest division and branch for each production role id.
--
-- data.employee_directory_rows used to unnest five role columns on every
-- raw.production_data row and sort them on every People-page read. That sort
-- spilled to disk and hit the authenticator's 8 second statement timeout.
-- The view now left joins this table. The sync refreshes it after a
-- successful production_data run. Readers never see an empty table: the
-- refresh upserts and deletes missing rows in one statement, with no truncate.

create table if not exists raw.employee_latest_context (
  user_id text primary key,
  division_id text,
  branch_id text,
  context_ts timestamptz,
  refreshed_at timestamptz not null default pg_catalog.now()
);

alter table raw.employee_latest_context enable row level security;

revoke all on raw.employee_latest_context from public, anon, authenticated;
grant select on raw.employee_latest_context to authenticated;
grant all on raw.employee_latest_context to service_role;

drop policy if exists report_read_authenticated on raw.employee_latest_context;
create policy report_read_authenticated on raw.employee_latest_context
  for select to authenticated
  using (auth.uid() is not null);

comment on table raw.employee_latest_context is
  'Latest division and branch for each production role user. Derived from raw.production_data. The app reads it through data.employee_directory_rows. Authenticated can select and cannot write.';

-- First non-empty string value for the key list. Non-strings are ignored.
-- Leading and trailing whitespace matches JavaScript trim() in
-- getPayloadTextValue: WhiteSpace (including Zs) and LineTerminator.
-- A whitespace-only earlier key is skipped, so the next key can win.
-- Not a REST RPC: app_private is not an exposed schema.
create or replace function app_private.payload_first_text(p_payload jsonb, p_keys text[])
returns text
language sql
immutable
security invoker
set search_path = ''
as $$
  select picked.value
  from pg_catalog.unnest(p_keys) with ordinality as keys(key, ord)
  cross join lateral (
    select p_payload -> keys.key as item
  ) extracted
  cross join lateral (
    select case
      when pg_catalog.jsonb_typeof(extracted.item) = 'string'
        then nullif(
          pg_catalog.regexp_replace(
            extracted.item #>> '{}',
            U&'^[[:space:]\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF]+|[[:space:]\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF]+$',
            '',
            'g'
          ),
          ''::text
        )
      else null
    end as value
  ) picked
  where picked.value is not null
  order by keys.ord
  limit 1;
$$;

revoke all on function app_private.payload_first_text(jsonb, text[]) from public, anon;
grant execute on function app_private.payload_first_text(jsonb, text[]) to authenticated, service_role;

create or replace function app_private.refresh_employee_latest_context()
returns void
language plpgsql
security definer
set search_path = ''
set work_mem = '64MB'
as $function$
begin
  -- Local to this transaction. Hosted PostgREST still cancels the call at
  -- the authenticator's 8 second statement_timeout (checked on PostgreSQL
  -- 15.8; production is 17). work_mem above keeps the role sort in memory.
  -- The measured production refresh is about 600 ms. The migration role is
  -- not under that timer and populates the table here.
  perform pg_catalog.set_config('statement_timeout', '10min', true);

  -- One refresh at a time. Identical snapshots already lock user_id in one
  -- order. Two snapshots can deadlock when one updates a row the other
  -- deletes. The lock lasts until the caller transaction ends. The migration
  -- calls this function in that same transaction, and other sessions cannot
  -- see the function until it commits.
  perform pg_catalog.pg_advisory_xact_lock(
    pg_catalog.hashtextextended('raw.employee_latest_context', 481516)
  );

  with next_rows as materialized (
    select distinct on (rc.user_id)
      rc.user_id,
      rc.division_id,
      rc.branch_id,
      rc.context_ts
    from (
      select
        role_user_id.role_user_id as user_id,
        nullif(btrim(p.division_id), ''::text) as division_id,
        nullif(btrim(p.branch_id), ''::text) as branch_id,
        coalesce(p.funded_date::timestamptz, p.closed_date::timestamptz, p.last_synced_at) as context_ts,
        p.last_synced_at,
        p.external_row_key
      from raw.production_data p
      cross join lateral unnest(array[
        nullif(btrim(p.loan_officer_id), ''::text),
        nullif(btrim(p.processor_id), ''::text),
        nullif(btrim(p.underwriter_id), ''::text),
        nullif(btrim(p.closer_id), ''::text),
        nullif(btrim(p.funder_id), ''::text)
      ]) as role_user_id(role_user_id)
      where role_user_id.role_user_id is not null
    ) rc
    order by rc.user_id, rc.context_ts desc nulls last, rc.last_synced_at desc nulls last, rc.external_row_key desc
  ),
  upserted as (
    insert into raw.employee_latest_context as stored (
      user_id,
      division_id,
      branch_id,
      context_ts,
      refreshed_at
    )
    select
      next_rows.user_id,
      next_rows.division_id,
      next_rows.branch_id,
      next_rows.context_ts,
      pg_catalog.now()
    from next_rows
    on conflict (user_id) do update set
      division_id = excluded.division_id,
      branch_id = excluded.branch_id,
      context_ts = excluded.context_ts,
      refreshed_at = excluded.refreshed_at
    returning stored.user_id
  )
  delete from raw.employee_latest_context as stored
  where not exists (
    select 1
    from next_rows
    where next_rows.user_id = stored.user_id
  )
  and (select count(*) from upserted) >= 0;
end;
$function$;

revoke all on function app_private.refresh_employee_latest_context() from public, anon, authenticated;
grant execute on function app_private.refresh_employee_latest_context() to service_role;

create or replace function data.refresh_employee_latest_context()
returns void
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  perform app_private.refresh_employee_latest_context();
end;
$function$;

revoke all on function data.refresh_employee_latest_context() from public, anon, authenticated;
grant execute on function data.refresh_employee_latest_context() to service_role;

comment on function data.refresh_employee_latest_context() is
  'Service-role refresh of raw.employee_latest_context from raw.production_data. Upserts and deletes missing rows in one statement. Does not truncate.';

select app_private.refresh_employee_latest_context();

create or replace view data.employee_directory_rows as
with employees_latest as (
  select distinct on (nullif(btrim(e.user_id), ''))
    nullif(btrim(e.user_id), '') as user_id,
    nullif(btrim(e.user_name), '') as user_name,
    nullif(btrim(e.user_email), '') as user_email,
    nullif(btrim(e.default_role), '') as default_role,
    e.raw_payload
  from raw.employees e
  where nullif(btrim(e.user_id), '') is not null
  order by nullif(btrim(e.user_id), ''), e.last_synced_at desc nulls last, e.external_row_key desc
),
division_lookup as (
  select distinct on (nullif(btrim(d.division_id), ''))
    nullif(btrim(d.division_id), '') as division_id,
    nullif(btrim(d.division_name), '') as division_name
  from raw.divisions d
  where nullif(btrim(d.division_id), '') is not null
  order by nullif(btrim(d.division_id), ''), d.last_synced_at desc nulls last, d.external_row_key desc
),
branch_lookup as (
  select distinct on (nullif(btrim(b.branch_id), ''))
    nullif(btrim(b.branch_id), '') as branch_id,
    nullif(btrim(b.branch_name), '') as branch_name
  from raw.branches b
  where nullif(btrim(b.branch_id), '') is not null
  order by nullif(btrim(b.branch_id), ''), b.last_synced_at desc nulls last, b.external_row_key desc
)
select
  e.user_id,
  coalesce(e.user_name, 'Employee ' || e.user_id) as user_name,
  e.user_email,
  e.default_role,
  e.raw_payload,
  lc.division_id as context_division_id,
  dl.division_name as context_division_name,
  lc.branch_id as context_branch_id,
  bl.branch_name as context_branch_name
from employees_latest e
left join raw.employee_latest_context lc on lc.user_id = e.user_id
left join division_lookup dl on dl.division_id = lc.division_id
left join branch_lookup bl on bl.branch_id = lc.branch_id
order by coalesce(e.user_name, e.user_id) asc;

alter view data.employee_directory_rows set (security_invoker = true);

revoke all on data.employee_directory_rows from public, anon;
grant select on data.employee_directory_rows to authenticated, service_role;

-- List reads ask for this instead of raw_payload. PostgREST exposes it as a
-- computed column of the view, not as its own RPC, because the argument is
-- the view row type. Same key order as getPayloadTextValue.
create or replace function data.employee_directory_payload_fields(p data.employee_directory_rows)
returns jsonb
language sql
stable
security invoker
set search_path = ''
as $$
  select pg_catalog.jsonb_strip_nulls(pg_catalog.jsonb_build_object(
    'user_id', app_private.payload_first_text(p.raw_payload, array['User ID', 'user_id']),
    'job_title', app_private.payload_first_text(p.raw_payload, array['Job Title', 'Title', 'Position', 'job_title', 'title', 'position']),
    'email', app_private.payload_first_text(p.raw_payload, array['Work Email', 'Email', 'User Email', 'work_email', 'email', 'user_email']),
    'mobile_phone', app_private.payload_first_text(p.raw_payload, array['Mobile Phone', 'Phone Number', 'Phone', 'Cell Phone', 'mobile_phone', 'phone_number', 'phone']),
    'division_id', app_private.payload_first_text(p.raw_payload, array['Division ID', 'division_id', 'DivisionId']),
    'division_name', app_private.payload_first_text(p.raw_payload, array['Division', 'Division Name', 'division', 'division_name']),
    'branch_name', app_private.payload_first_text(p.raw_payload, array['Branch', 'Branch Name', 'branch', 'branch_name']),
    'branch_id', app_private.payload_first_text(p.raw_payload, array['Branch ID', 'branch_id', 'BranchId'])
  ));
$$;

revoke all on function data.employee_directory_payload_fields(data.employee_directory_rows) from public, anon;
grant execute on function data.employee_directory_payload_fields(data.employee_directory_rows) to authenticated, service_role;
