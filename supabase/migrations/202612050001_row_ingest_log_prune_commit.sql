-- Procedures that commit cannot carry a SET clause. Keep the cron wrapper's
-- Denver guard, but move commits to an unpinned inner procedure.

create or replace procedure raw.prune_row_ingest_log_batches(
  p_batch_size integer default 2000,
  p_max_batches integer default 100
)
language plpgsql
security invoker
as $procedure$
declare
  v_deleted integer;
  v_batches integer := 0;
  v_max integer := least(greatest(coalesce(p_max_batches, 100), 1), 500);
  v_batch integer := least(greatest(coalesce(p_batch_size, 2000), 1), 5000);
begin
  loop
    exit when v_batches >= v_max;
    v_deleted := raw.prune_row_ingest_log_batch(v_batch);
    v_batches := v_batches + 1;
    commit;
    exit when v_deleted = 0;
  end loop;
end;
$procedure$;

alter procedure raw.prune_row_ingest_log_batches(integer, integer) reset search_path;

revoke all on procedure raw.prune_row_ingest_log_batches(integer, integer)
  from public, anon, authenticated;
grant execute on procedure raw.prune_row_ingest_log_batches(integer, integer)
  to service_role;

comment on procedure raw.prune_row_ingest_log_batches(integer, integer) is
  'Deletes expired raw.row_ingest_log rows in committed batches. Has no SET clause so COMMIT is valid. Does not vacuum or reindex.';

alter procedure raw.prune_row_ingest_log(integer, integer) reset search_path;

create or replace procedure raw.prune_row_ingest_log(
  p_batch_size integer default 2000,
  p_max_batches integer default 100
)
language plpgsql
security invoker
as $procedure$
declare
  v_max integer := least(greatest(coalesce(p_max_batches, 100), 1), 500);
  v_batch integer := least(greatest(coalesce(p_batch_size, 2000), 1), 5000);
begin
  if extract(hour from (pg_catalog.now() at time zone 'America/Denver')) <> 2 then
    return;
  end if;

  call raw.prune_row_ingest_log_batches(v_batch, v_max);
end;
$procedure$;

alter procedure raw.prune_row_ingest_log(integer, integer) reset search_path;

revoke all on procedure raw.prune_row_ingest_log(integer, integer)
  from public, anon, authenticated;
grant execute on procedure raw.prune_row_ingest_log(integer, integer)
  to service_role;

comment on procedure raw.prune_row_ingest_log(integer, integer) is
  'Runs the Denver 02:xx raw.row_ingest_log prune through a committed-batch procedure. Does not vacuum or reindex.';
