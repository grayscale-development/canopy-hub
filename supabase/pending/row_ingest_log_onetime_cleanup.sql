-- NEEDS SEPARATE OK
--
-- Not a migration. Do not move this file into supabase/migrations.
-- Do not run it from CI, deploy, or app startup.
-- Do not run it as part of dashboard-snapshot verification.
--
-- Production raw.row_ingest_log is about 1.28M rows and 4 GB because every
-- morning logged a full payload for unchanged rows. After the cheap-log
-- change, the nightly procedure raw.prune_row_ingest_log keeps up with new
-- rows. It will not clear years of backlog in one capped night.
--
-- Zach runs this by hand, outside a transaction, against the database he
-- names. Each statement commits on its own. Stop if a statement is cancelled
-- and rerun the same statement; finished batches stay deleted.
--
-- This script does not VACUUM and does not REINDEX. Those are further
-- separate steps after the delete, and they also need an explicit OK:
--
--   vacuum (analyze) raw.row_ingest_log;
--   reindex index concurrently raw.row_ingest_log_pkey;
--
-- REINDEX CONCURRENTLY cannot run inside a transaction.

-- Repeat until the select returns 0. 2000 rows keeps each delete short.
delete from raw.row_ingest_log
where id in (
  select id
  from raw.row_ingest_log
  where created_at < now() - interval '14 days'
  order by created_at
  limit 2000
);

-- Progress check. Run between delete batches.
select count(*) as older_than_14_days
from raw.row_ingest_log
where created_at < now() - interval '14 days';
