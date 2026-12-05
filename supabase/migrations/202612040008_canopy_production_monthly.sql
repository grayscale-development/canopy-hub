-- Precompute canopy production totals for the home chart.
--
-- data.canopy_production_last_12_months aggregated raw.production_data on
-- every page load. funded_date is a date and the view compared it to
-- `date - interval` (a timestamp). That operator is not leakproof, so under
-- RLS Postgres kept only `funded_date is not null` as the index condition
-- and filtered every funded row. The PostgREST read hit the 8s authenticator
-- statement_timeout on 4 Dec 2026.
--
-- The refresh stores the last 13 months. The view still builds the 12-month
-- window from current_date and left joins, so a new month before the next
-- sync is zeros rather than a missing month or a 13th row. A failed refresh
-- does not delete or overwrite the last good rows. The source of truth stays
-- raw.production_data.
--
-- Rollback: docs/canopy-production-monthly/ROLLBACK.sql
-- (restore the previous view, then drop the table and the functions).

create table if not exists data.canopy_production_monthly (
  month_start date primary key,
  funded_count integer not null,
  funded_volume numeric not null,
  refreshed_at timestamptz not null
);

alter table data.canopy_production_monthly enable row level security;

revoke all on data.canopy_production_monthly from public, anon, authenticated;
grant select on data.canopy_production_monthly to authenticated, service_role;
grant usage on schema data to authenticated, service_role;

drop policy if exists report_read_authenticated on data.canopy_production_monthly;
create policy report_read_authenticated
  on data.canopy_production_monthly
  for select
  to authenticated
  using ((select auth.uid()) is not null);

comment on table data.canopy_production_monthly is
  'Monthly funded count and volume for the home chart. Readers see the last successful refresh. Writes go through app_private.refresh_canopy_production_monthly.';

create or replace function app_private.refresh_canopy_production_monthly()
returns void
language plpgsql
security definer
set search_path = ''
as $function$
declare
  -- 13 months: the month before the view window through the current month.
  -- current_date matches the view. Do not switch this to America/Denver;
  -- the old view used the database current_date and the totals must match.
  v_window_start date := (
    pg_catalog.date_trunc('month', current_date)::date - interval '12 months'
  )::date;
  v_window_end date := (
    pg_catalog.date_trunc('month', current_date)::date + interval '1 month'
  )::date;
begin
  -- Local cap for a direct session. On PostgreSQL 15, set_config inside a
  -- function does not extend the PostgREST authenticator's 8s timer and
  -- does not arm a timer when the session timeout is 0. The ::date bounds
  -- are what keep this on the funded_date index, under that 8s cap.
  perform pg_catalog.set_config('statement_timeout', '120s', true);

  -- One statement. Readers see either the previous rows or the new rows.
  -- A scan error fails the statement and writes nothing. A data-modifying
  -- CTE runs to completion whether or not a later clause reads it, so this
  -- statement has no extra guard. A successful refresh that sees no funded
  -- rows deletes the stored months. The view then shows 12 zeros, the same
  -- result as the old live view.
  with next_rows as (
    select
      pg_catalog.date_trunc('month', p.funded_date)::date as month_start,
      count(*)::integer as funded_count,
      coalesce(pg_catalog.sum(coalesce(p.loan_amount, 0)), 0)::numeric as funded_volume
    from raw.production_data p
    where p.funded_date is not null
      and p.funded_date >= v_window_start
      and p.funded_date < v_window_end
    group by 1
  ),
  upserted as (
    insert into data.canopy_production_monthly as snapshot (
      month_start,
      funded_count,
      funded_volume,
      refreshed_at
    )
    select
      next_rows.month_start,
      next_rows.funded_count,
      next_rows.funded_volume,
      pg_catalog.clock_timestamp()
    from next_rows
    on conflict (month_start) do update
      set funded_count = excluded.funded_count,
          funded_volume = excluded.funded_volume,
          refreshed_at = excluded.refreshed_at
    returning snapshot.month_start
  )
  delete from data.canopy_production_monthly existing
  where not exists (
    select 1
    from next_rows
    where next_rows.month_start = existing.month_start
  );
end;
$function$;

revoke all on function app_private.refresh_canopy_production_monthly()
  from public, anon, authenticated;
grant execute on function app_private.refresh_canopy_production_monthly()
  to service_role;
grant usage on schema app_private to service_role;

comment on function app_private.refresh_canopy_production_monthly() is
  'Service-role rebuild of the last 13 canopy production months. Date bounds are cast to date so the funded_date index can be used. Does not leave a half-written snapshot.';

create or replace function data.refresh_canopy_production_monthly()
returns void
language plpgsql
security invoker
set search_path = ''
as $function$
begin
  perform app_private.refresh_canopy_production_monthly();
end;
$function$;

revoke all on function data.refresh_canopy_production_monthly()
  from public, anon, authenticated;
grant execute on function data.refresh_canopy_production_monthly()
  to service_role;

comment on function data.refresh_canopy_production_monthly() is
  'Service-role wrapper. data-sync calls this after a successful production_data sync.';

-- Populate before the view swap so a reader never hits an empty snapshot
-- that replaced a live aggregate in the same migration.
select app_private.refresh_canopy_production_monthly();

create or replace view data.canopy_production_last_12_months
with (security_invoker = true) as
with month_window as (
  select pg_catalog.generate_series(
    pg_catalog.date_trunc('month', current_date)::date - interval '11 months',
    pg_catalog.date_trunc('month', current_date)::date,
    interval '1 month'
  )::date as month_start
)
select
  pg_catalog.to_char(month_window.month_start, 'YYYY-MM') as month_key,
  pg_catalog.to_char(month_window.month_start, 'Mon YYYY') as label,
  coalesce(snapshot.funded_count, 0)::integer as funded_count,
  coalesce(snapshot.funded_volume, 0)::numeric as funded_volume
from month_window
left join data.canopy_production_monthly snapshot using (month_start)
order by month_window.month_start asc;

alter view data.canopy_production_last_12_months set (security_invoker = true);

revoke all on data.canopy_production_last_12_months from public, anon;
grant select on data.canopy_production_last_12_months to authenticated, service_role;

comment on view data.canopy_production_last_12_months is
  'Twelve months of canopy funded count and volume, oldest first. Missing snapshot months are zeros. Does not scan raw.production_data.';

-- Down: do not execute this file's tail. The runnable rollback is
-- docs/canopy-production-monthly/ROLLBACK.sql. It restores the previous
-- view definition verbatim (the body below), re-applies security_invoker
-- and the authenticated/service_role select grants from
-- 202610130001_security_hardening.sql, then drops the table and functions.
--
-- create or replace view data.canopy_production_last_12_months as
-- with month_window as (
--   select generate_series(
--     date_trunc('month', current_date)::date - interval '11 months',
--     date_trunc('month', current_date)::date,
--     interval '1 month'
--   )::date as month_start
-- ),
-- aggregated as (
--   select
--     date_trunc('month', funded_date)::date as month_start,
--     count(*)::integer as funded_count,
--     coalesce(sum(coalesce(loan_amount, 0)), 0)::numeric as funded_volume
--   from raw.production_data
--   where funded_date is not null
--     and funded_date >= (date_trunc('month', current_date)::date - interval '11 months')
--     and funded_date < (date_trunc('month', current_date)::date + interval '1 month')
--   group by 1
-- )
-- select
--   to_char(month_window.month_start, 'YYYY-MM') as month_key,
--   to_char(month_window.month_start, 'Mon YYYY') as label,
--   coalesce(aggregated.funded_count, 0)::integer as funded_count,
--   coalesce(aggregated.funded_volume, 0)::numeric as funded_volume
-- from month_window
-- left join aggregated using (month_start)
-- order by month_window.month_start asc;
