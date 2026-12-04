-- Event list runs as the table owner so the loan-number index is used.
--
-- data.get_department_dashboard_events was security invoker. RLS on raw.*
-- (report_read_authenticated: auth.uid() is not null) then wrapped
-- nullif(btrim(...)), which is not leakproof, so the lookup against
-- raw.production_data could not use idx_raw_production_data_loan_number_branch.
-- Each of the 100 page rows seq-scanned production_data. Measured 4 Dec 2026
-- as an authenticated user with department-dashboard.events.view: 15.8s
-- underwriting, 11.5s processing, cut off by the 8s authenticator timeout.
-- The same call as table owner is 150-286ms.
--
-- The body moves to app_private, security definer, search_path = ''. The
-- permission check is unchanged. The data function stays a security invoker
-- wrapper with the same signature and grants. Also raises refresh_slow from
-- 120s to 600s: a full underwriting variant build measures 156-169s.

create or replace function app_private.get_department_dashboard_events(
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
security definer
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

revoke all on function app_private.get_department_dashboard_events(text, text, date, date, text, text, integer, integer, date)
  from public, anon;
grant execute on function app_private.get_department_dashboard_events(text, text, date, date, text, text, integer, integer, date)
  to authenticated, service_role;

comment on function app_private.get_department_dashboard_events(text, text, date, date, text, text, integer, integer, date) is
  'Paged department event list. Security definer so the loan-number index is used. Requires department-dashboard.events.view unless the role is service_role. Does not read raw_payload.';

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
language sql
stable
security invoker
set search_path = ''
as $$
  select app_private.get_department_dashboard_events(
    p_department,
    p_branch_id,
    p_event_month,
    p_event_week,
    p_event,
    p_org_id,
    p_event_limit,
    p_event_offset,
    p_reference_date
  );
$$;

revoke all on function data.get_department_dashboard_events(text, text, date, date, text, text, integer, integer, date)
  from public, anon;
grant execute on function data.get_department_dashboard_events(text, text, date, date, text, text, integer, integer, date)
  to authenticated, service_role;

comment on function data.get_department_dashboard_events(text, text, date, date, text, text, integer, integer, date) is
  'Paged department event list. Requires department-dashboard.events.view. Does not read raw_payload. Delegates to the app_private security definer. The authenticator statement_timeout (8s) is the cap.';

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

  -- Page loads and snapshot reads use 3s. A full underwriting variant
  -- build measures 156-169s, so refresh_slow starts at 10 minutes.
  if v_duration_ms > 600000 then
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
