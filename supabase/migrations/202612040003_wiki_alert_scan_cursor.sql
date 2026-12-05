-- Resume cursor for the wiki alerts scan.
--
-- Additive. Does not truncate, vacuum, reindex, or update existing alert rows.
-- The scan writes these columns. Old code ignores them.
-- Down SQL is in docs/wiki-alerts-scan/SPEC.md.

alter table public.wiki_alert_scan_state
  add column if not exists cursor_page_id uuid references public.wiki_nodes(id) on delete set null,
  add column if not exists cursor_updated_at timestamptz,
  add column if not exists pass_started_at timestamptz,
  add column if not exists pass_max_updated_at timestamptz,
  add column if not exists pass_full boolean not null default false,
  add column if not exists pass_had_failure boolean not null default false,
  add column if not exists run_started_at timestamptz;

comment on column public.wiki_alert_scan_state.cursor_page_id is
  'Last wiki page fully processed in the current pass. Null when no pass is in progress.';
comment on column public.wiki_alert_scan_state.cursor_updated_at is
  'updated_at of cursor_page_id. The scan orders pages by (updated_at, id).';
comment on column public.wiki_alert_scan_state.pass_started_at is
  'When the current multi-invocation pass started. Null after the pass completes.';
comment on column public.wiki_alert_scan_state.pass_max_updated_at is
  'Frozen upper bound for updated_at for the current pass.';
comment on column public.wiki_alert_scan_state.pass_full is
  'True when this pass ignores the watermark, including a resumed manual full scan.';
comment on column public.wiki_alert_scan_state.pass_had_failure is
  'True when any invocation in this pass failed a page. The watermark stays put.';
comment on column public.wiki_alert_scan_state.run_started_at is
  'Set at the start of an invocation and cleared when that invocation saves. A stale value means the previous run was killed.';

do $drop$
declare
  v_name text;
begin
  for v_name in
    select c.conname
    from pg_constraint c
    where c.conrelid = 'public.hub_alerts'::regclass
      and c.contype = 'c'
      and pg_get_constraintdef(c.oid) ilike '%kind%'
  loop
    execute format('alter table public.hub_alerts drop constraint %I', v_name);
  end loop;
end
$drop$;

alter table public.hub_alerts add constraint hub_alerts_kind_check
  check (kind in (
    'page_slow',
    'snapshot_read_slow',
    'refresh_slow',
    'refresh_failed',
    'sync_failed',
    'sync_missed_cutoff',
    'alerts_scan_failed'
  ));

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
    'sync_missed_cutoff',
    'alerts_scan_failed'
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
  elsif v_kind = 'alerts_scan_failed' then
    if exists (
      select 1
      from public.hub_alerts existing
      where existing.kind = 'alerts_scan_failed'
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
