-- Serialize morning data-sync and drop leftover duplicate indexes.
--
-- The pre-cutover idx_* names moved to raw with the tables. idx_raw_* copies
-- remain. Duplicate indexes were already dropped in production by hand.
-- Additive otherwise. Does not vacuum, reindex, or truncate.

drop index if exists raw.idx_production_data_branch_id;
drop index if exists raw.idx_production_data_division_id;
drop index if exists raw.idx_production_data_funded_date;
drop index if exists raw.idx_production_data_loan_number;
drop index if exists raw.idx_production_data_loan_officer_id;
drop index if exists raw.idx_production_data_processor_id;
drop index if exists raw.idx_production_data_underwriter_id;
drop index if exists raw.idx_file_quality_data_branch_id;
drop index if exists raw.idx_file_quality_data_division_id;
drop index if exists raw.idx_file_quality_data_loan_number;
drop index if exists raw.idx_specialist_points_old_event_date;
drop index if exists raw.idx_specialist_points_old_user_event;

do $mig$
declare
  existing_job_id bigint;
begin
  if to_regnamespace('cron') is null then
    raise notice 'pg_cron is not installed; data-sync watchdog was not scheduled';
    return;
  end if;

  select jobid
  into existing_job_id
  from cron.job
  where jobname = 'data_sync_dispatch_watchdog_0645_phoenix';

  if existing_job_id is not null then
    perform cron.unschedule(existing_job_id);
  end if;

  perform cron.schedule(
    'data_sync_dispatch_watchdog_0645_phoenix',
    '45 13 * * *',
    $job$
      with secrets as (
        select
          coalesce(
            (select decrypted_secret from vault.decrypted_secrets where name = 'SUPABASE_URL' limit 1),
            (select decrypted_secret from vault.decrypted_secrets where name = 'supabase_project_url' limit 1)
          ) as project_url,
          coalesce(
            (select decrypted_secret from vault.decrypted_secrets where name = 'INTERNAL_FUNCTION_BEARER_TOKEN' limit 1),
            (select decrypted_secret from vault.decrypted_secrets where name = 'internal_function_bearer_token' limit 1),
            (select decrypted_secret from vault.decrypted_secrets where name = 'SUPABASE_SERVICE_ROLE_KEY' limit 1)
          ) as bearer_token
      )
      select
        case
          when extract(hour from (now() at time zone 'America/Phoenix')) = 6
               and project_url is not null
               and bearer_token is not null
          then net.http_post(
            url := project_url || '/functions/v1/data-sync-dispatch',
            headers := jsonb_build_object(
              'Content-Type', 'application/json',
              'Authorization', 'Bearer ' || bearer_token
            ),
            body := '{"mode":"watchdog"}'::jsonb,
            timeout_milliseconds := 120000
          )
          else null
        end
      from secrets;
    $job$
  );
end;
$mig$;
