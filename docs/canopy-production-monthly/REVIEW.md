# Second review of the canopy production monthly snapshot

Reviewed head `937890ee062877cfd0d113dfb6efbd0316a92cea`. Verdict: approve. No must-fix. CI on that head was green (migration upgrade, lint/typecheck, unit tests, Deno edge tests, build, local Supabase DB/RLS, Playwright smoke).

## Should-fix

1. The canopy refresh ran only inside `DASHBOARD_SNAPSHOT_SOURCES`. Removing `production_data` from that set would stop the home chart from refreshing while the sync still reported success. Fixed in `9783424adda943d30398dae29c58e78ae16bd4ba`. `syncRefreshTasks` chooses department snapshots when the source is in the set and the status is success, and the canopy refresh when `shouldRefreshCanopyProduction` is true (`production_data`, success, and not a continuation), even if the source is not in the set. Both share one `Promise.all` and one `waitUntil` or `await`, before the queue handoff. A failure in one does not skip the other. The employee-context refresh stays after the handoff.

2. The refresh RPC had no timeout retry, and the helper collapsed the PostgREST error to `{ message }` before `57014` could be classified. `set_config('statement_timeout')` inside the function does not raise the authenticator's 8s cap. Fixed in `9783424adda943d30398dae29c58e78ae16bd4ba`. `refreshCanopyProductionMonthly` wraps the RPC in `retryOnceOnTimeout` and classifies the original error (`message` and `code`). A failed retry is logged and may insert `refresh_failed`. The sync status does not change.

## Nits

Fixed in `555a5506d8be6c1bed0f408de42d1686e52b86b8`.

- Removed the always-true `(select count(*) from upserted) >= 0` predicate. A data-modifying CTE runs to completion either way, so the predicate was not a guard. No empty-result guard was added: a successful refresh with no funded rows deletes stored months, and the view shows 12 zeros, matching the old live view. The upsert and the delete stay one statement. The trigger-failure test still passes.
- `ROLLBACK.sql` runs `comment on view data.canopy_production_last_12_months is null` in the same transaction. Earlier migrations did not set a comment on that view.
- PGlite now checks `search_path=` on `app_private.refresh_canopy_production_monthly`, that `authenticated` cannot execute it and `service_role` can, that `ROLLBACK.sql` restores the old 12-row view and drops the table and both functions, and that an empty funded refresh leaves 12 zero months.

## Checked, not changed

Security grants, RLS, the 13-month store with the 12-month view, and the read-committed refresh stay as reviewed. The chart select is unchanged.
