# Pending database changes

Files in this directory are **not** migrations. Deploy runs `supabase db push` on `supabase/migrations` only. Nothing here runs on merge, in CI, or at app startup.

Do not move these files into `supabase/migrations` without Zach's explicit OK. Do not run them against production or staging from this branch.

| File | What it changes | Why it is held |
| --- | --- | --- |
| `autovacuum_department_tables.sql` | Autovacuum scale factor 0.02 and threshold 1000 on the four raw tables that feed the department dashboards and the ingest log. | Reloptions on hot tables. Needs a separate OK. |
| `row_ingest_log_onetime_cleanup.sql` | Batched delete of `raw.row_ingest_log` rows older than 14 days. Comments only for a later `VACUUM` and `REINDEX`. | The table is about 4 GB in production. A one-time delete, vacuum, or reindex needs a separate OK and must not ride along with deploy. |

The ongoing prune is `raw.prune_row_ingest_log` in `supabase/migrations/202612030002_ingest_hash_and_log_prune.sql`. That procedure is capped and does not vacuum.
