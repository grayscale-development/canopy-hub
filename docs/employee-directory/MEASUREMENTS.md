# Employee directory timings

Local synthetic run on 4 Dec 2026, plus the parent's production read from the same day. Nothing in this worktree connected to staging or production.

## Production (real data, read-only)

Parent session, 4 Dec 2026 about 3:20 PM MST. PostgreSQL 17. Read-only, session temp tables only. `authenticated` statement timeout is 8 seconds.

| Read | Result |
| --- | --- |
| Old view, `authenticated`, warm | p50 769 ms, p95 815 ms |
| Old view, `authenticated`, cold single run | 4,255 ms, 7.2 MB sort spill |
| Old view under load, earlier the same day | 7,938 ms, then cancelled at 8 seconds. 1,028 rows, 909 temp blocks |
| New view shape with a precomputed context table, `authenticated` | p50 11.2 ms, p95 13.9 ms |
| Refresh query | about 600 ms for 827 context rows |

The new-view number is the join to the context table. It does not include `employee_directory_payload_fields`. That function reads `raw_payload` on the row it is passed and does not query `raw.employees` or `raw.production_data` again.

The local section below is a separate synthetic fixture on PostgreSQL 15.8. It is not the production measurement.

## How

Throwaway container `emp-dir-measure`, image `public.ecr.aws/supabase/postgres:15.8.1.085`, host port 55443, removed after these numbers were captured. Started with `shared_buffers=128MB` and `max_connections=20`. Session `work_mem` stayed at the image default, which is inside the 2–4 MB band. Connected as `supabase_admin` (the image's `postgres` role is not a superuser). The shared `canopy-hub-sync` stack was not used.

| Setting | Value |
| --- | --- |
| `server_version` | 15.8 |
| `work_mem` (session, the reads) | 4 MB |
| `shared_buffers` | 128 MB |
| `statement_timeout` (this session) | 0, so the old view was allowed to finish |
| `work_mem` inside `app_private.refresh_employee_latest_context` | 64 MB (`SET` on the function) |

Fixture:

| Table | Rows |
| --- | --- |
| `raw.production_data` | 64,092, each `raw_payload` a jsonb object with a 1,500-character pad |
| `raw.employees` | 1,028 current rows plus 40 older duplicates of the first 40 ids |
| `raw.divisions` | 12 current plus 12 older duplicates |
| `raw.branches` | 40 current plus 40 older duplicates |

Role columns use those 1,028 employee ids, with some nulls and blanks, so the directory and the cache both hold 1,028 users. That matches the production row count of the view. It is still synthetic data: ids, dates, and payloads are generated, and the old view's temp spill on this laptop is not the production spill.

The timed statement is the old PostgREST shape, including `raw_payload`. The view's `order by coalesce(user_name, user_id)` applies. The app list select after this change omits `raw_payload` and pages by `user_id`; that select was not the one timed.

```sql
explain (analyze, buffers, format json)
select user_id, user_name, user_email, default_role, raw_payload,
  context_division_id, context_division_name,
  context_branch_id, context_branch_name
from data.employee_directory_rows;
```

Twenty runs before the migration (old `latest_context` unnest) and twenty after (join to `raw.employee_latest_context`). `execution_ms` is `EXPLAIN` `Execution Time` (planning excluded). Percentiles are `percentile_cont`. Temp blocks are the sum of every `Temp Written Blocks` and `Temp Read Blocks` value in the plan JSON, so the before total can cover more than one sort node. A block is 8 KB.

## Directory select

| Phase | Runs | Min ms | p50 ms | p95 ms | Max ms | Temp written | Temp read | Rows |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Before (compute `latest_context`) | 20 | 326.4 | 352.2 | 363.6 | 365.6 | 12,131 | 12,082 | 1,028 |
| After (join the cache) | 20 | 2.3 | 2.7 | 3.4 | 4.4 | 0 | 0 | 1,028 |

Temp written and temp read were the same on every run of a phase (min = max).

Targets for the new view: p95 under 100 ms, temp blocks written = 0. Both met on this fixture (p95 3.4 ms, 0 temp blocks). The before p95 of 364 ms is faster than production's 7,938 ms because this is a local SSD and a generated payload, and the session timeout was off. The before plan still spilled on every run. The after plan did not.

## Refresh

`app_private.refresh_employee_latest_context()` against the same 64,092 production rows.

| Call | Duration |
| --- | ---: |
| Migration populate (`psql` elapsed time) | 330.289 ms |
| Later call 1 | 317.4 ms |
| Later call 2 | 330.7 ms |
| Later call 3 | 328.5 ms |
| Later call 4 | 315.3 ms |
| Later call 5 | 308.7 ms |

After those calls: 1,028 directory rows, 1,028 cache rows, 64,092 production rows.

Target: refresh under 8 seconds, because a function `statement_timeout` does not extend the authenticator's 8 second timer (checked on PostgreSQL 15.8; production is 17 and uses the same cap). Met on this fixture (about 310–330 ms). The production refresh query finished in about 600 ms for 827 context rows. The migration role is not under that 8 second cap; the next `production_data` sync is.
