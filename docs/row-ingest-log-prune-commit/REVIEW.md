# Second review

- **HIGH — fixed.** The deployment security check would reject the two new
  no-`search_path` procedures as `function_search_path_mutable`, blocking the
  deploy after migration. The acceptance is now limited to those two `raw`
  procedures at `WARN` level and `function` type; tests reject another `raw`
  function with the same lint.
- **MEDIUM — fixed.** The outer-procedure PGlite assertion assumed `exec()`
  returned `undefined`, but it returns a result array on Linux. It now awaits
  the call solely to assert that it does not throw.
- **MEDIUM — fixed.** Regression coverage did not demonstrate migration
  reapplication or the missing-policy fallback. The PGlite setup applies this
  migration twice, and the test verifies that the batch procedure uses the
  14-day fallback when its policy row is absent.
- **LOW — fixed.** The specification cited an untracked report rather than
  reproducible commands. It now gives the exact targeted Vitest command, the
  sandbox limitation, the completed lint/typecheck results, and the narrowly
  scoped security-advisor rationale.

No unqualified table, function, or procedure reference was found in either
procedure body: application objects use `raw.*` and time uses
`pg_catalog.now()`. SQL operators and `AT TIME ZONE` resolve through the
implicitly searched `pg_catalog`.
