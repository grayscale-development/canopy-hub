-- Cheap source-hash lookups and a row_ingest_log prune that commits each batch.
--
-- Does not delete existing rows when the migration is applied. The nightly
-- job calls the procedure with a cap. The one-time backlog wipe stays in
-- supabase/pending and is not run here.

-- Allow "skipped" so a rejected row can keep its payload. NOT VALID skips a
-- scan of the existing multi-gigabyte table. Old rows already use the previous
-- action list, which is a subset of this one.
do $mig$
declare
  v_name text;
begin
  if to_regclass('raw.row_ingest_log') is null then
    return;
  end if;

  for v_name in
    select con.conname
    from pg_constraint con
    join pg_class rel on rel.oid = con.conrelid
    join pg_namespace nsp on nsp.oid = rel.relnamespace
    where nsp.nspname = 'raw'
      and rel.relname = 'row_ingest_log'
      and con.contype = 'c'
      and pg_get_constraintdef(con.oid) ilike '%action%'
  loop
    execute format('alter table raw.row_ingest_log drop constraint %I', v_name);
  end loop;

  alter table raw.row_ingest_log
    add constraint row_ingest_log_action_check
    check (action in ('inserted', 'updated', 'unchanged', 'failed', 'skipped'))
    not valid;
end;
$mig$;

create or replace function app_private.load_source_record_hashes(
  p_table text,
  p_keys text[]
) returns table(external_row_key text, source_record_hash text)
language plpgsql
security definer
set search_path = ''
as $function$
declare
  v_table text := lower(btrim(coalesce(p_table, '')));
begin
  if v_table not in (
    'production_data',
    'divisions',
    'branches',
    'employees',
    'corporate_turn_times',
    'file_quality_data',
    'specialist_points_old',
    'specialist_points_new',
    'processing_assistant_orgs',
    'underwriting_orgs',
    'processing_events',
    'underwriting_events'
  ) then
    raise exception 'Unsupported target table' using errcode = '22023';
  end if;

  if p_keys is null or cardinality(p_keys) = 0 then
    return;
  end if;

  -- authenticator statement_timeout is 8s and is armed on the outer PostgREST
  -- statement. On PostgreSQL 15, set_config('statement_timeout') and a function
  -- SET clause do not extend that timer. Reject a large array and force an
  -- index nested loop so one call stays inside the outer limit.
  if cardinality(p_keys) > 500 then
    raise exception 'Hash lookup accepts at most 500 keys' using errcode = '22023';
  end if;

  perform set_config('enable_seqscan', 'off', true);

  return query execute format(
    'select t.external_row_key, t.source_record_hash
     from unnest($1::text[]) as k(external_row_key)
     join raw.%I t on t.external_row_key = k.external_row_key',
    v_table
  ) using p_keys;
end;
$function$;

revoke all on function app_private.load_source_record_hashes(text, text[])
  from public, anon, authenticated;
grant execute on function app_private.load_source_record_hashes(text, text[])
  to service_role;
grant usage on schema app_private to service_role;

create or replace function raw.load_source_record_hashes(
  p_table text,
  p_keys text[]
) returns table(external_row_key text, source_record_hash text)
language sql
security invoker
set search_path = ''
as $$
  select *
  from app_private.load_source_record_hashes(p_table, p_keys);
$$;

revoke all on function raw.load_source_record_hashes(text, text[])
  from public, anon, authenticated;
grant execute on function raw.load_source_record_hashes(text, text[])
  to service_role;

comment on function raw.load_source_record_hashes(text, text[]) is
  'Service-role lookup of source_record_hash by primary key. At most 500 keys. Uses an index nested loop. Does not raise statement_timeout.';

-- One batch and no commit, so tests and a SQL caller can prune without
-- transaction control. The procedure below commits between batches.
create or replace function raw.prune_row_ingest_log_batch(
  p_batch_size integer default 2000
) returns integer
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  v_deleted integer;
  v_cutoff timestamptz;
  v_batch integer := least(greatest(coalesce(p_batch_size, 2000), 1), 5000);
begin
  select pg_catalog.now() - policy.retention_interval
  into v_cutoff
  from raw.retention_policies policy
  where policy.policy_key = 'row_ingest_log_90d';

  if v_cutoff is null then
    v_cutoff := pg_catalog.now() - interval '14 days';
  end if;

  delete from raw.row_ingest_log as log
  where log.id in (
    select old.id
    from raw.row_ingest_log old
    where old.created_at < v_cutoff
    order by old.created_at
    limit v_batch
  );

  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$function$;

revoke all on function raw.prune_row_ingest_log_batch(integer)
  from public, anon, authenticated;
grant execute on function raw.prune_row_ingest_log_batch(integer)
  to service_role;

-- Each batch commits. A timeout loses one batch, not the night.
-- The Denver hour check matches data_retention_cleanup_daily_0230_denver:
-- the job is scheduled at 08:30 and 09:30 UTC and acts only at 02:00 Denver.
create or replace procedure raw.prune_row_ingest_log(
  p_batch_size integer default 2000,
  p_max_batches integer default 100
)
language plpgsql
security invoker
set search_path = ''
as $procedure$
declare
  v_deleted integer;
  v_batches integer := 0;
  v_max integer := least(greatest(coalesce(p_max_batches, 100), 1), 500);
  v_batch integer := least(greatest(coalesce(p_batch_size, 2000), 1), 5000);
begin
  if extract(hour from (pg_catalog.now() at time zone 'America/Denver')) <> 2 then
    return;
  end if;

  loop
    exit when v_batches >= v_max;
    v_deleted := raw.prune_row_ingest_log_batch(v_batch);
    v_batches := v_batches + 1;
    commit;
    exit when v_deleted = 0;
  end loop;
end;
$procedure$;

revoke all on procedure raw.prune_row_ingest_log(integer, integer)
  from public, anon, authenticated;
grant execute on procedure raw.prune_row_ingest_log(integer, integer)
  to service_role;

comment on procedure raw.prune_row_ingest_log(integer, integer) is
  'Deletes expired raw.row_ingest_log rows in committed batches, using created_at. Does not vacuum or reindex. No-ops unless the Denver hour is 2.';

do $mig$
declare
  existing_job_id bigint;
begin
  if to_regnamespace('cron') is null then
    raise notice 'pg_cron is not installed; row ingest prune was not scheduled';
    return;
  end if;

  select jobid
  into existing_job_id
  from cron.job
  where jobname = 'row_ingest_log_prune_daily_0230_denver';

  if existing_job_id is not null then
    perform cron.unschedule(existing_job_id);
  end if;

  -- CALL so the procedure may commit. pg_cron runs a CALL outside the
  -- transaction wrapper it uses for plain SQL.
  perform cron.schedule(
    'row_ingest_log_prune_daily_0230_denver',
    '30 8,9 * * *',
    'CALL raw.prune_row_ingest_log(2000, 100)'
  );
end;
$mig$;
