# Measurements

Production numbers are from the 4 Dec 2026 finding. The totals check below is a later read-only `SELECT` on production. This work did not write to production or staging.

Throwaway numbers are from PostgreSQL 15.19 in Docker (`postgres:15`), container `p12mo-pg`, bound to `127.0.0.1:55448` only. `shared_buffers` was 256MB. The container was removed after the run. It was not the shared local Supabase stack, and it did not use ports 54321–54327.

## Production, before this change

| Fact | Value |
| --- | --- |
| PostgREST select, `pg_stat_statements` since 2026-03-19 | 259 calls, mean 2140 ms, max 7632 ms, sd 2527 ms |
| 2026-12-04 20:47:57Z | 8089 ms, then HTTP 500 (`57014`). A second call took 5336 ms. |
| 2026-12-04 23:28:14Z | 8058 ms, then HTTP 500. `current_month_*` on that page was 380–640 ms. |
| `raw.production_data` | 64,092 rows, 243 MB, about 3.8 KB per row |
| Authenticated plan, current view | Index condition was only `funded_date is not null`. 18,436 buffers. 9,294 rows removed by the filter. 82 ms warm, 2,195 ms on one run. |
| Same aggregate with `::date` bounds | Range in the index condition. 9,203 buffers, 40 ms. |
| Cached plan, no other sessions | 4,613 ms, then 25 ms. |

## Throwaway fixture

| Fact | Value |
| --- | --- |
| Rows | 64,092 |
| Heap | 250 MB |
| Total relation size | 253 MB |
| Average row | 3,747 bytes (`pad` stored `plain`, so it stays in the heap) |
| `funded_date` | null on every 5th row, otherwise spread over 500 days |
| Index | `idx_raw_production_data_funded_date` |
| RLS | enabled, `authenticated` select using `auth.uid() is not null`, same shape as production |
| Role | `authenticated`, `statement_timeout` 8s on the role. The session used 60s so a slow run would still report a time. None of the 20 runs exceeded 8s. |
| Claims | `request.jwt.claims` with a non-null `sub` |

The query was the PostgREST shape:

```sql
select month_key, label, funded_count, funded_volume
from data.canopy_production_last_12_months;
```

Twenty runs, then the migration, then twenty runs. Nearest rank: p50 is the 10th sorted value, p95 is the 19th.

## Before (live view)

The planner chose a sequential scan. The date range stayed in the Filter, next to the RLS check. 29,330 rows were removed by the filter. Warm runs touched 32,046 shared buffers.

| | ms | shared hit | shared read |
| --- | --- | --- | --- |
| p50 | 69.567 | 32046 | 0 |
| p95 | 74.073 | 32046 | 0 |
| min | 68.447 | | |
| max | 77.204 | 32046 | 41 (first run) |

With `enable_seqscan` off, the same view used the funded-date index the way production does: index condition `funded_date is not null` only, date range in the Filter, 16,512 rows removed by the filter, 32,046 heap blocks, 32,092 shared hit buffers, 157 ms. The extra pages versus production's 18,436 buffers are the inline 3.7 KB pad. Production toasts the wide payload, so a heap fetch touches fewer pages. The predicate problem is the same.

## After (snapshot view)

The view reads `data.canopy_production_monthly` (13 rows). RLS is an initplan, `(select auth.uid()) is not null`.

| | ms | shared hit | shared read |
| --- | --- | --- | --- |
| p50 | 0.150 | 4 | 0 |
| p95 | 0.162 | 4 | 0 |
| min | 0.127 | | |
| max | 0.162 | 4 | 0 |

p95 is under 10 ms. Buffers are under 50.

## Refresh and totals

`app_private.refresh_canopy_production_monthly()` on this fixture:

| Call | ms |
| --- | --- |
| 1 | 54.204 |
| 2 | 52.473 |
| 3 | 51.583 |

Row-by-row diff of `month_key`, `label`, `funded_count`, `funded_volume` between the new view and the previous view definition: **0 rows**.

The 12 months on this fixture (both definitions):

| month_key | label | funded_count | funded_volume |
| --- | --- | --- | --- |
| 2026-01 | Jan 2026 | 3200 | 4226339.84 |
| 2026-02 | Feb 2026 | 2816 | 3718352.64 |
| 2026-03 | Mar 2026 | 3200 | 4224459.52 |
| 2026-04 | Apr 2026 | 3072 | 4054540.80 |
| 2026-05 | May 2026 | 3200 | 4222499.84 |
| 2026-06 | Jun 2026 | 3072 | 4052659.20 |
| 2026-07 | Jul 2026 | 3200 | 4220540.16 |
| 2026-08 | Aug 2026 | 3200 | 4219540.48 |
| 2026-09 | Sep 2026 | 3094 | 4085914.93 |
| 2026-10 | Oct 2026 | 3096 | 4088268.00 |
| 2026-11 | Nov 2026 | 3096 | 4087339.20 |
| 2026-12 | Dec 2026 | 516 | 681132.90 |

## Prod read-only totals check (Dec 4 2026, 6:01 PM America/Phoenix)

The current view and the same aggregate with `::date` bounds were compared on production for all 12 months. Zero differences. This was a `SELECT` only. No write.

| month_key | funded_count | funded_volume |
| --- | --- | --- |
| 2026-01 | 651 | 217109924 |
| 2026-02 | 830 | 298193102.39 |
| 2026-03 | 1033 | 360009184.52 |
| 2026-04 | 923 | 331437316.18 |
| 2026-05 | 961 | 323318327.86 |
| 2026-06 | 964 | 330213769 |
| 2026-07 | 850 | 291503857 |
| 2026-08 | 829 | 273950018.55 |
| 2026-09 | 810 | 262853721.51 |
| 2026-10 | 761 | 242933005.10 |
| 2026-11 | 563 | 184759934.16 |
| 2026-12 | 57 | 18504537 |

Final throwaway timings, same run as the tables above (20 runs, throwaway PostgreSQL 15, 64,092 rows): before p50 69.567 ms, p95 74.073 ms, 32,046 buffers; after p50 0.150 ms, p95 0.162 ms, 4 buffers.

## Not measured here

Twenty production page loads with no 5xx. That needs the migration and the `data-sync` deploy. It is listed as a post-merge check in `SPEC.md` and in `docs/releases/2.2.6-deploy.md`. A local Next.js page load was not run: this worktree has no Supabase URL or keys, and the shared dev servers on ports 3000–3003 belong to other work.
