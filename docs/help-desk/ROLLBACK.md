# Local rollback

Do not deploy this demo or merge it into production. To remove the feature from a local database, apply `supabase/rollbacks/202612060001_helpdesk.sql` with a local database operator, or reset a disposable local database after removing the migration from the local checkout. The rollback permanently deletes all Help Desk tickets, messages, suggestions, corrections, memberships, and Help Desk permission assignments. Back up any data you need first.

Remove or revert the local feature commits and sidebar entry together with the schema. Demo Auth users are shared local test identities and are not removed by the SQL rollback; remove them separately only if desired. Do not run the rollback against any hosted database. The retired worktree is outside this task and must not be touched.
