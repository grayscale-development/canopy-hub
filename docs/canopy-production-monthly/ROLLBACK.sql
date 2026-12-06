-- Roll back 202612040008_canopy_production_monthly.
--
-- Restores data.canopy_production_last_12_months to the definition from
-- 202607270001_source_neutral_data_sync_refactor.sql, then re-applies
-- security_invoker and the select grants from
-- 202610130001_security_hardening.sql (authenticated and service_role,
-- no anon). Then drops the snapshot table and the refresh functions.
--
-- No data loss: raw.production_data is unchanged. Run this as the migration
-- owner in one transaction. Reverting the pull request before merge is
-- enough if this migration has not been applied.
--
-- The view had no comment in the earlier migrations. This transaction
-- clears the snapshot comment so the restored view does not claim it
-- skips raw.production_data.
--
-- vercel rollback does not apply until the commit is deployed. After
-- deploy, rolling the app back without this SQL leaves the new view in
-- place, which is still safe. Running this SQL without rolling the app
-- back is also safe: the view columns do not change.

begin;

create or replace view data.canopy_production_last_12_months as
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

alter view data.canopy_production_last_12_months set (security_invoker = true);
revoke all on data.canopy_production_last_12_months from public, anon;
grant select on data.canopy_production_last_12_months to authenticated, service_role;
comment on view data.canopy_production_last_12_months is null;

drop function if exists data.refresh_canopy_production_monthly();
drop function if exists app_private.refresh_canopy_production_monthly();
drop table if exists data.canopy_production_monthly;

commit;
