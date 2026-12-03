-- Department dashboard snapshots.
--
-- Signed-in users read one stored payload instead of running
-- data.get_department_dashboard on the page. The refresh function calls that
-- function, so metric definitions stay in one place. A failed refresh does
-- not delete or overwrite the last good row.
--
-- Additive. Does not truncate, vacuum, or reindex. The 7:00 and 8:00
-- America/Phoenix cron only upserts snapshots. The 9:00 cron only inserts
-- hub_alerts rows. Neither job sends mail.

create table if not exists public.hub_alerts (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default pg_catalog.now(),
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

drop policy if exists hub_alerts_read_advanced on public.hub_alerts;
create policy hub_alerts_read_advanced on public.hub_alerts
  for select to authenticated
  using (
    public.user_has_permission_code(auth.uid(), 'advanced-settings.access')
  );

comment on table public.hub_alerts is
  'Operator alerts for slow dashboard reads and failed morning syncs. Settings → Data syncs lists them. Nothing in this table sends mail.';

create or replace function app_private.insert_hub_alert(
  p_kind text,
  p_message text,
  p_source_key text default null,
  p_department text default null,
  p_run_id uuid default null,
  p_duration_ms integer default null,
  p_details jsonb default '{}'::jsonb
) returns uuid
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_kind text := lower(btrim(coalesce(p_kind, '')));
  v_now timestamptz := pg_catalog.clock_timestamp();
  v_phoenix_date date := (pg_catalog.timezone('America/Phoenix', v_now))::date;
  v_hour_start timestamptz;
  v_id uuid;
begin
  if v_kind not in (
    'page_slow',
    'snapshot_read_slow',
    'refresh_slow',
    'refresh_failed',
    'sync_failed',
    'sync_missed_cutoff'
  ) then
    raise exception 'Unsupported hub alert kind: %', p_kind using errcode = '22023';
  end if;

  if v_kind in ('page_slow', 'snapshot_read_slow', 'refresh_slow', 'refresh_failed') then
    v_hour_start := pg_catalog.date_trunc('hour', pg_catalog.timezone('America/Phoenix', v_now))
      at time zone 'America/Phoenix';
    if exists (
      select 1
      from public.hub_alerts existing
      where existing.kind = v_kind
        and coalesce(existing.department, '') = coalesce(nullif(btrim(p_department), ''), '')
        and coalesce(existing.source_key, '') = coalesce(nullif(btrim(p_source_key), ''), '')
        and existing.created_at >= v_hour_start
    ) then
      return null;
    end if;
  elsif v_kind = 'sync_failed' and p_run_id is not null then
    if exists (
      select 1
      from public.hub_alerts existing
      where existing.kind = 'sync_failed'
        and existing.run_id = p_run_id
    ) then
      return null;
    end if;
  elsif v_kind = 'sync_missed_cutoff' then
    if exists (
      select 1
      from public.hub_alerts existing
      where existing.kind = 'sync_missed_cutoff'
        and coalesce(existing.source_key, '') = coalesce(nullif(btrim(p_source_key), ''), '')
        and existing.phoenix_date = v_phoenix_date
    ) then
      return null;
    end if;
  end if;

  insert into public.hub_alerts (
    kind,
    source_key,
    department,
    run_id,
    duration_ms,
    message,
    details,
    phoenix_date,
    created_at
  ) values (
    v_kind,
    nullif(btrim(p_source_key), ''),
    nullif(btrim(p_department), ''),
    p_run_id,
    p_duration_ms,
    left(coalesce(nullif(btrim(p_message), ''), v_kind), 2000),
    coalesce(p_details, '{}'::jsonb),
    v_phoenix_date,
    v_now
  )
  returning id into v_id;

  return v_id;
end;
$function$;

revoke all on function app_private.insert_hub_alert(text, text, text, text, uuid, integer, jsonb)
  from public, anon, authenticated;
grant execute on function app_private.insert_hub_alert(text, text, text, text, uuid, integer, jsonb)
  to service_role;

create or replace function data.insert_hub_alert(
  p_kind text,
  p_message text,
  p_source_key text default null,
  p_department text default null,
  p_run_id uuid default null,
  p_duration_ms integer default null,
  p_details jsonb default '{}'::jsonb
) returns uuid
language sql
security invoker
set search_path = ''
as $$
  select app_private.insert_hub_alert(
    p_kind,
    p_message,
    p_source_key,
    p_department,
    p_run_id,
    p_duration_ms,
    p_details
  );
$$;

revoke all on function data.insert_hub_alert(text, text, text, text, uuid, integer, jsonb)
  from public, anon, authenticated;
grant execute on function data.insert_hub_alert(text, text, text, text, uuid, integer, jsonb)
  to service_role;

create table if not exists raw.department_dashboard_snapshots (
  department text not null check (department in ('processing', 'underwriting')),
  branch_id text not null default '',
  org_id text not null default '',
  event_month date,
  event_month_key date generated always as (coalesce(event_month, '0001-01-01'::date)) stored,
  payload jsonb not null,
  computed_at timestamptz not null,
  source_sync_run_ids uuid[] not null default '{}'::uuid[],
  status text not null default 'ready' check (status = 'ready'),
  constraint department_dashboard_snapshots_key
    unique (department, branch_id, org_id, event_month_key)
);

alter table raw.department_dashboard_snapshots enable row level security;

revoke all on raw.department_dashboard_snapshots from public, anon, authenticated;
grant select on raw.department_dashboard_snapshots to authenticated;
grant all on raw.department_dashboard_snapshots to service_role;

drop policy if exists report_read_authenticated on raw.department_dashboard_snapshots;
create policy report_read_authenticated on raw.department_dashboard_snapshots
  for select to authenticated
  using (auth.uid() is not null);

comment on table raw.department_dashboard_snapshots is
  'Daily department dashboard payloads. Empty branch_id and org_id mean all. Null event_month means the whole window. Readers always see the last successful payload.';

create or replace view data.department_dashboard_snapshots
with (security_invoker = true) as
select
  department,
  branch_id,
  org_id,
  event_month,
  payload,
  computed_at,
  source_sync_run_ids,
  status
from raw.department_dashboard_snapshots;

revoke all on data.department_dashboard_snapshots from public, anon;
grant select on data.department_dashboard_snapshots to authenticated, service_role;

create or replace function app_private.upsert_department_dashboard_snapshot(
  p_department text,
  p_branch_id text,
  p_org_id text,
  p_event_month date,
  p_payload jsonb,
  p_sync_run_ids uuid[]
) returns void
language plpgsql
security definer
set search_path = ''
as $function$
begin
  insert into raw.department_dashboard_snapshots (
    department,
    branch_id,
    org_id,
    event_month,
    payload,
    computed_at,
    source_sync_run_ids,
    status
  ) values (
    p_department,
    coalesce(p_branch_id, ''),
    coalesce(p_org_id, ''),
    p_event_month,
    p_payload,
    pg_catalog.clock_timestamp(),
    coalesce(p_sync_run_ids, '{}'::uuid[]),
    'ready'
  )
  on conflict on constraint department_dashboard_snapshots_key
  do update set
    payload = excluded.payload,
    computed_at = excluded.computed_at,
    source_sync_run_ids = excluded.source_sync_run_ids,
    status = 'ready';
end;
$function$;

revoke all on function app_private.upsert_department_dashboard_snapshot(text, text, text, date, jsonb, uuid[])
  from public, anon, authenticated;

create or replace function app_private.refresh_department_dashboard_snapshots(
  p_department text,
  p_sync_run_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
set work_mem = '64MB'
as $function$
declare
  v_department text := lower(btrim(coalesce(p_department, '')));
  v_ref date := (pg_catalog.timezone('America/Denver', pg_catalog.now()))::date;
  v_started timestamptz := pg_catalog.clock_timestamp();
  v_default jsonb;
  v_payload jsonb;
  v_built integer := 0;
  v_failed integer := 0;
  v_branch text;
  v_org text;
  v_month date;
  v_duration_ms integer;
  v_run_ids uuid[];
  v_error text;
begin
  if v_department not in ('processing', 'underwriting') then
    raise exception 'Unsupported department: %', p_department using errcode = '22023';
  end if;

  if p_sync_run_id is null then
    v_run_ids := '{}'::uuid[];
  else
    v_run_ids := array[p_sync_run_id];
  end if;

  begin
    v_default := data.get_department_dashboard(
      v_department, null, null, null, null, null, 0, 0, v_ref
    );
    perform app_private.upsert_department_dashboard_snapshot(
      v_department, '', '', null, v_default, v_run_ids
    );
    v_built := v_built + 1;
  exception when others then
    v_failed := v_failed + 1;
    v_default := null;
    v_error := left(sqlerrm, 500);
  end;

  if v_default is not null then
    for v_branch in
      select nullif(btrim(item->>'id'), '')
      from jsonb_array_elements(coalesce(v_default->'filters'->'branches', '[]'::jsonb)) item
    loop
      exit when pg_catalog.clock_timestamp() - v_started > interval '14 minutes';
      if v_branch is null then
        continue;
      end if;
      begin
        v_payload := data.get_department_dashboard(
          v_department, v_branch, null, null, null, null, 0, 0, v_ref
        );
        perform app_private.upsert_department_dashboard_snapshot(
          v_department, v_branch, '', null, v_payload, v_run_ids
        );
        v_built := v_built + 1;
      exception when others then
        v_failed := v_failed + 1;
      end;
    end loop;

    for v_org in
      select nullif(btrim(item->>'id'), '')
      from jsonb_array_elements(coalesce(v_default->'filters'->'orgs', '[]'::jsonb)) item
    loop
      exit when pg_catalog.clock_timestamp() - v_started > interval '14 minutes';
      if v_org is null then
        continue;
      end if;
      begin
        v_payload := data.get_department_dashboard(
          v_department, null, null, null, null, v_org, 0, 0, v_ref
        );
        perform app_private.upsert_department_dashboard_snapshot(
          v_department, '', v_org, null, v_payload, v_run_ids
        );
        v_built := v_built + 1;
      exception when others then
        v_failed := v_failed + 1;
      end;
    end loop;

    for v_month in
      select case
        when item->>'id' ~ '^\d{4}-\d{2}-\d{2}$' then (item->>'id')::date
        else null
      end
      from jsonb_array_elements(coalesce(v_default->'filters'->'months', '[]'::jsonb)) item
    loop
      exit when pg_catalog.clock_timestamp() - v_started > interval '14 minutes';
      if v_month is null then
        continue;
      end if;
      begin
        v_payload := data.get_department_dashboard(
          v_department, null, v_month, null, null, null, 0, 0, v_ref
        );
        perform app_private.upsert_department_dashboard_snapshot(
          v_department, '', '', v_month, v_payload, v_run_ids
        );
        v_built := v_built + 1;
      exception when others then
        v_failed := v_failed + 1;
      end;
    end loop;
  end if;

  v_duration_ms := floor(extract(epoch from (pg_catalog.clock_timestamp() - v_started)) * 1000)::integer;

  if v_failed > 0 then
    begin
      perform app_private.insert_hub_alert(
        'refresh_failed',
        format('Department dashboard snapshot refresh failed for %s keys.', v_failed),
        null,
        v_department,
        p_sync_run_id,
        v_duration_ms,
        jsonb_build_object('built', v_built, 'failed', v_failed, 'error', v_error)
      );
    exception when others then
      null;
    end;
  end if;

  -- Page loads and snapshot reads use 3s. A normal refresh is already
  -- longer than that (about 6s for underwriting, longer with variants),
  -- so refresh_slow starts at 2 minutes.
  if v_duration_ms > 120000 then
    begin
      perform app_private.insert_hub_alert(
        'refresh_slow',
        format('Department dashboard snapshot refresh took %s ms.', v_duration_ms),
        null,
        v_department,
        p_sync_run_id,
        v_duration_ms,
        jsonb_build_object('built', v_built, 'failed', v_failed)
      );
    exception when others then
      null;
    end;
  end if;

  return jsonb_build_object(
    'department', v_department,
    'built', v_built,
    'failed', v_failed,
    'duration_ms', v_duration_ms
  );
end;
$function$;

revoke all on function app_private.refresh_department_dashboard_snapshots(text, uuid)
  from public, anon, authenticated;
grant execute on function app_private.refresh_department_dashboard_snapshots(text, uuid)
  to service_role;
grant usage on schema app_private to service_role;

create or replace function data.refresh_department_dashboard_snapshots(
  p_department text,
  p_sync_run_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app_private.refresh_department_dashboard_snapshots(p_department, p_sync_run_id);
$$;

revoke all on function data.refresh_department_dashboard_snapshots(text, uuid)
  from public, anon, authenticated;
grant execute on function data.refresh_department_dashboard_snapshots(text, uuid)
  to service_role;

-- One default snapshot. PostgREST's authenticator statement_timeout is 8s and
-- cannot be raised from inside a function on PostgreSQL 15, so the sync path
-- must not build every branch, org, and month in one call. That full pass is
-- the pg_cron job, which sets a 15 minute timeout around this function.
create or replace function app_private.refresh_department_dashboard_snapshot_default(
  p_department text,
  p_sync_run_id uuid default null
) returns jsonb
language plpgsql
security definer
set search_path = ''
set work_mem = '64MB'
as $function$
declare
  v_department text := lower(btrim(coalesce(p_department, '')));
  v_ref date := (pg_catalog.timezone('America/Denver', pg_catalog.now()))::date;
  v_started timestamptz := pg_catalog.clock_timestamp();
  v_default jsonb;
  v_run_ids uuid[];
  v_duration_ms integer;
begin
  if v_department not in ('processing', 'underwriting') then
    raise exception 'Unsupported department: %', p_department using errcode = '22023';
  end if;

  if p_sync_run_id is null then
    v_run_ids := '{}'::uuid[];
  else
    v_run_ids := array[p_sync_run_id];
  end if;

  v_default := data.get_department_dashboard(
    v_department, null, null, null, null, null, 0, 0, v_ref
  );
  perform app_private.upsert_department_dashboard_snapshot(
    v_department, '', '', null, v_default, v_run_ids
  );

  v_duration_ms := floor(extract(epoch from (pg_catalog.clock_timestamp() - v_started)) * 1000)::integer;
  return jsonb_build_object(
    'department', v_department,
    'built', 1,
    'failed', 0,
    'duration_ms', v_duration_ms
  );
end;
$function$;

revoke all on function app_private.refresh_department_dashboard_snapshot_default(text, uuid)
  from public, anon, authenticated;
grant execute on function app_private.refresh_department_dashboard_snapshot_default(text, uuid)
  to service_role;

create or replace function data.refresh_department_dashboard_snapshot_default(
  p_department text,
  p_sync_run_id uuid default null
) returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app_private.refresh_department_dashboard_snapshot_default(p_department, p_sync_run_id);
$$;

revoke all on function data.refresh_department_dashboard_snapshot_default(text, uuid)
  from public, anon, authenticated;
grant execute on function data.refresh_department_dashboard_snapshot_default(text, uuid)
  to service_role;

comment on function data.refresh_department_dashboard_snapshots(text, uuid) is
  'Service-role refresh of one department snapshot set. Calls data.get_department_dashboard. Does not delete last-good rows.';

-- Event page. Permission matches the page gate. raw_payload is not read.
-- A function SET statement_timeout does not shorten the authenticator's 8s
-- timer on PostgreSQL 15, so this function does not pretend to. The role
-- timeout is the cap. The page keeps the summary when this call fails.
create or replace function data.get_department_dashboard_events(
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
stable
security invoker
set search_path = ''
as $function$
declare
  v_department text := lower(btrim(coalesce(p_department, '')));
  v_branch text := nullif(btrim(p_branch_id), '');
  v_org text := nullif(btrim(p_org_id), '');
  v_event text := nullif(btrim(p_event), '');
  v_month date := case when p_event_month is null then null else pg_catalog.date_trunc('month', p_event_month)::date end;
  v_week date := case when p_event_week is null then null else pg_catalog.date_trunc('week', p_event_week)::date end;
  v_limit integer := least(greatest(coalesce(p_event_limit, 100), 0), 200);
  v_offset integer := greatest(coalesce(p_event_offset, 0), 0);
  v_end date := p_reference_date;
  v_start date := (pg_catalog.date_trunc('month', p_reference_date)::date - interval '12 months')::date;
  v_total integer := 0;
  v_rows jsonb := '[]'::jsonb;
begin
  if v_department not in ('processing', 'underwriting') then
    raise exception 'Unsupported department: %', p_department using errcode = '22023';
  end if;

  if coalesce(auth.role(), '') <> 'service_role'
    and not app_private.user_has_permission_code(auth.uid(), 'department-dashboard.events.view')
  then
    return jsonb_build_object('total', 0, 'limit', 0, 'offset', 0, 'rows', '[]'::jsonb);
  end if;

  with events as (
    select
      'processing'::text as department,
      nullif(btrim(e.app_id), '') as app_id,
      nullif(btrim(e.organization_id), '') as organization_id,
      nullif(btrim(e.organization_name), '') as organization_name,
      nullif(btrim(e.loan_program_code), '') as loan_program_code,
      nullif(btrim(e.employee_id), '') as employee_id,
      nullif(btrim(e.employee_name), '') as employee_name,
      nullif(btrim(e.event), '') as event_name,
      e.event_date,
      e.event_at,
      e.points,
      e.processing_net_workdays,
      e.released_to_closer,
      e.closing_deadline,
      e.docs_to_closing,
      e.is_closing_funding_rush,
      null::date as submitted_for_initial_review,
      null::date as initial_review_complete,
      null::numeric as workdays_in_initial_review,
      null::numeric as workdays_in_underwriting,
      null::numeric as workdays_in_conditions,
      null::numeric as qc_count,
      null::numeric as avg_qc_score,
      null::boolean as is_bad_loan,
      e.external_row_key
    from raw.processing_events e
    where v_department = 'processing'
      and e.event_date >= v_start
      and e.event_date <= v_end
    union all
    select
      'underwriting'::text,
      nullif(btrim(e.app_id), ''),
      nullif(btrim(e.organization_id), ''),
      nullif(btrim(e.organization_name), ''),
      nullif(btrim(e.loan_program_code), ''),
      nullif(btrim(e.employee_id), ''),
      nullif(btrim(e.employee_name), ''),
      nullif(btrim(e.event), ''),
      e.event_date,
      e.event_at,
      e.points,
      null::numeric,
      null::date,
      null::date,
      null::numeric,
      null::boolean,
      e.submitted_for_initial_review,
      e.initial_review_complete,
      e.workdays_in_initial_review,
      e.workdays_in_underwriting,
      e.workdays_in_conditions,
      e.qc_count,
      e.avg_qc_score,
      e.is_bad_loan,
      e.external_row_key
    from raw.underwriting_events e
    where v_department = 'underwriting'
      and e.event_date >= v_start
      and e.event_date <= v_end
  ),
  filtered as (
    select events.*
    from events
    where (
        v_month is null
        or (events.event_date >= v_month and events.event_date < (v_month + interval '1 month')::date)
      )
      and (
        v_week is null
        or (events.event_date >= v_week and events.event_date < (v_week + interval '7 days')::date)
      )
      and (v_event is null or lower(events.event_name) = lower(v_event))
      and (
        v_org is null
        or coalesce(events.organization_id, events.organization_name) = v_org
      )
      and (
        v_branch is null
        or exists (
          select 1
          from (
            select nullif(btrim(p.branch_id), '') as branch_id
            from raw.production_data p
            where nullif(btrim(p.loan_number), '') = events.app_id
            order by p.last_synced_at desc nulls last, p.external_row_key desc
            limit 1
          ) newest
          where newest.branch_id = v_branch
        )
      )
  ),
  counted as (
    select count(*)::integer as total from filtered
  ),
  page as (
    select *
    from filtered
    order by event_date desc nulls last, event_at desc nulls last, employee_name asc nulls last, app_id asc nulls last, external_row_key asc
    limit v_limit
    offset v_offset
  ),
  decorated as (
    select
      page.*,
      picked.branch_id,
      coalesce(bl.branch_name, case when picked.branch_id is null then null else 'Branch ' || picked.branch_id end) as branch_name,
      coalesce(
        el.user_name,
        page.employee_name,
        case when page.employee_id is null then 'Unassigned' else 'Employee ' || page.employee_id end
      ) as employee_label,
      coalesce(
        ol.org_name,
        page.organization_name,
        case when page.organization_id is null then 'Unassigned' else 'Org ' || page.organization_id end
      ) as organization_label
    from page
    left join lateral (
      select nullif(btrim(p.branch_id), '') as branch_id
      from raw.production_data p
      where nullif(btrim(p.loan_number), '') = page.app_id
      order by p.last_synced_at desc nulls last, p.external_row_key desc
      limit 1
    ) picked on true
    left join lateral (
      select nullif(btrim(b.branch_name), '') as branch_name
      from raw.branches b
      where nullif(btrim(b.branch_id), '') = picked.branch_id
      order by b.last_synced_at desc nulls last, b.external_row_key desc
      limit 1
    ) bl on true
    left join lateral (
      select nullif(btrim(emp.user_name), '') as user_name
      from raw.employees emp
      where nullif(btrim(emp.user_id), '') = page.employee_id
      order by emp.last_synced_at desc nulls last, emp.external_row_key desc
      limit 1
    ) el on true
    left join lateral (
      select nullif(btrim(org.org_name), '') as org_name
      from raw.processing_assistant_orgs org
      where v_department = 'processing'
        and nullif(btrim(org.org_id), '') = page.organization_id
      order by org.last_synced_at desc nulls last, org.external_row_key desc
      limit 1
    ) pol on true
    left join lateral (
      select nullif(btrim(org.org_name), '') as org_name
      from raw.underwriting_orgs org
      where v_department = 'underwriting'
        and nullif(btrim(org.org_id), '') = page.organization_id
      order by org.last_synced_at desc nulls last, org.external_row_key desc
      limit 1
    ) uol on true
    cross join lateral (
      select coalesce(pol.org_name, uol.org_name) as org_name
    ) ol
  )
  select counted.total, coalesce((
    select jsonb_agg(
      jsonb_build_object(
        'app_id', decorated.app_id,
        'organization_id', decorated.organization_id,
        'organization_name', decorated.organization_label,
        'loan_program_code', decorated.loan_program_code,
        'employee_id', decorated.employee_id,
        'employee_name', decorated.employee_label,
        'event', decorated.event_name,
        'event_date', decorated.event_date,
        'event_at', decorated.event_at,
        'points', decorated.points,
        'branch_id', decorated.branch_id,
        'branch_name', decorated.branch_name,
        'processing_net_workdays', decorated.processing_net_workdays,
        'released_to_closer', decorated.released_to_closer,
        'closing_deadline', decorated.closing_deadline,
        'docs_to_closing', decorated.docs_to_closing,
        'is_closing_funding_rush', decorated.is_closing_funding_rush,
        'submitted_for_initial_review', decorated.submitted_for_initial_review,
        'initial_review_complete', decorated.initial_review_complete,
        'workdays_in_initial_review', decorated.workdays_in_initial_review,
        'workdays_in_underwriting', decorated.workdays_in_underwriting,
        'workdays_in_conditions', decorated.workdays_in_conditions,
        'qc_count', decorated.qc_count,
        'avg_qc_score', decorated.avg_qc_score,
        'is_bad_loan', decorated.is_bad_loan
      )
      order by decorated.event_date desc nulls last, decorated.event_at desc nulls last, decorated.employee_label asc, decorated.app_id asc, decorated.external_row_key asc
    )
    from decorated
  ), '[]'::jsonb)
  into v_total, v_rows
  from counted;

  return jsonb_build_object(
    'total', coalesce(v_total, 0),
    'limit', v_limit,
    'offset', v_offset,
    'rows', coalesce(v_rows, '[]'::jsonb)
  );
end;
$function$;

revoke all on function data.get_department_dashboard_events(text, text, date, date, text, text, integer, integer, date)
  from public, anon;
grant execute on function data.get_department_dashboard_events(text, text, date, date, text, text, integer, integer, date)
  to authenticated, service_role;

comment on function data.get_department_dashboard_events(text, text, date, date, text, text, integer, integer, date) is
  'Paged department event list. Requires department-dashboard.events.view. Does not read raw_payload. The authenticator statement_timeout (8s) is the cap.';

-- Same shape as idx_raw_underwriting_events_event_date_cover. Plain CREATE
-- INDEX, not CONCURRENTLY, because supabase db push runs this file in a
-- transaction. Processing is about 19k rows. SHARE lock, reads continue.
create index if not exists idx_raw_processing_events_event_date_cover
  on raw.processing_events (event_date)
  include (
    app_id,
    organization_id,
    organization_name,
    loan_program_code,
    employee_id,
    employee_name,
    event,
    event_at,
    points,
    processing_net_workdays,
    released_to_closer,
    closing_deadline,
    docs_to_closing,
    is_closing_funding_rush,
    external_row_key
  );

create or replace function app_private.raise_dashboard_sync_cutoff_alerts()
returns integer
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_now timestamptz := pg_catalog.now();
  v_start timestamptz;
  v_end timestamptz;
  v_source text;
  v_raised integer := 0;
begin
  if extract(hour from (v_now at time zone 'America/Phoenix')) <> 9 then
    return 0;
  end if;

  v_start := pg_catalog.date_trunc('day', v_now at time zone 'America/Phoenix') at time zone 'America/Phoenix';
  v_end := v_start + interval '1 day';

  foreach v_source in array array['production_data', 'processing_events', 'underwriting_events']
  loop
    if not exists (
      select 1
      from raw.sync_runs run
      where run.source_key = v_source
        and run.status = 'success'
        and run.completed_at >= v_start
        and run.completed_at < v_end
    ) then
      perform app_private.insert_hub_alert(
        'sync_missed_cutoff',
        format('%s had no successful sync by 9:00 AM America/Phoenix.', v_source),
        v_source,
        null,
        null,
        null,
        '{}'::jsonb
      );
      v_raised := v_raised + 1;
    end if;
  end loop;

  return v_raised;
end;
$function$;

revoke all on function app_private.raise_dashboard_sync_cutoff_alerts()
  from public, anon, authenticated;
grant execute on function app_private.raise_dashboard_sync_cutoff_alerts()
  to service_role;

create or replace function data.raise_dashboard_sync_cutoff_alerts()
returns integer
language sql
security invoker
set search_path = ''
as $$
  select app_private.raise_dashboard_sync_cutoff_alerts();
$$;

revoke all on function data.raise_dashboard_sync_cutoff_alerts()
  from public, anon, authenticated;
grant execute on function data.raise_dashboard_sync_cutoff_alerts()
  to service_role;

do $mig$
declare
  existing_job_id bigint;
begin
  if to_regnamespace('cron') is null then
    raise notice 'pg_cron is not installed; department dashboard snapshot jobs were not scheduled';
    return;
  end if;

  select jobid into existing_job_id
  from cron.job
  where jobname = 'department_dashboard_snapshot_refresh_processing';
  if existing_job_id is not null then
    perform cron.unschedule(existing_job_id);
  end if;

  select jobid into existing_job_id
  from cron.job
  where jobname = 'department_dashboard_snapshot_refresh_underwriting';
  if existing_job_id is not null then
    perform cron.unschedule(existing_job_id);
  end if;

  select jobid into existing_job_id
  from cron.job
  where jobname = 'department_dashboard_sync_cutoff';
  if existing_job_id is not null then
    perform cron.unschedule(existing_job_id);
  end if;

  -- set local is its own statement. pg_cron runs the command in one
  -- transaction, so the timeout applies to the refresh select. A function
  -- SET statement_timeout does not arm a timer on PostgreSQL 15.
  perform cron.schedule(
    'department_dashboard_snapshot_refresh_processing',
    '0 14,15 * * *',
    $job$
      set local statement_timeout = '15min';
      select case
        when extract(hour from (now() at time zone 'America/Phoenix')) in (7, 8)
          then app_private.refresh_department_dashboard_snapshots('processing', null)
        else null
      end;
    $job$
  );

  perform cron.schedule(
    'department_dashboard_snapshot_refresh_underwriting',
    '0 14,15 * * *',
    $job$
      set local statement_timeout = '15min';
      select case
        when extract(hour from (now() at time zone 'America/Phoenix')) in (7, 8)
          then app_private.refresh_department_dashboard_snapshots('underwriting', null)
        else null
      end;
    $job$
  );

  perform cron.schedule(
    'department_dashboard_sync_cutoff',
    '0 16 * * *',
    $job$
      select app_private.raise_dashboard_sync_cutoff_alerts();
    $job$
  );
end;
$mig$;
