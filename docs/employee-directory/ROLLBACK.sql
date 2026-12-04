-- Restore the pre-cache employee directory view and drop the derived cache.
--
-- The view body below is the production pg_get_viewdef of
-- data.employee_directory_rows captured 4 Dec 2026, verbatim.
-- Context rows are derived from raw.production_data. Dropping the table
-- does not delete employees, loans, divisions, or branches.
--
-- Run with: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/employee-directory/ROLLBACK.sql
-- Then revert the application commit that calls data.refresh_employee_latest_context.
-- The script also deletes supabase_migrations.schema_migrations version
-- 202612040005, so the next `supabase db push --linked --include-all` can
-- proceed after that file is gone. Merge the revert before the next deploy.

begin;

drop function if exists data.employee_directory_payload_fields(data.employee_directory_rows);

create or replace view data.employee_directory_rows as
 WITH employees_latest AS (
         SELECT DISTINCT ON ((NULLIF(btrim(e_1.user_id), ''::text))) NULLIF(btrim(e_1.user_id), ''::text) AS user_id,
            NULLIF(btrim(e_1.user_name), ''::text) AS user_name,
            NULLIF(btrim(e_1.user_email), ''::text) AS user_email,
            NULLIF(btrim(e_1.default_role), ''::text) AS default_role,
            e_1.raw_payload
           FROM raw.employees e_1
          WHERE NULLIF(btrim(e_1.user_id), ''::text) IS NOT NULL
          ORDER BY (NULLIF(btrim(e_1.user_id), ''::text)), e_1.last_synced_at DESC NULLS LAST, e_1.external_row_key DESC
        ), role_context AS (
         SELECT role_user_id.role_user_id AS user_id,
            NULLIF(btrim(p.division_id), ''::text) AS division_id,
            NULLIF(btrim(p.branch_id), ''::text) AS branch_id,
            COALESCE(p.funded_date::timestamp with time zone, p.closed_date::timestamp with time zone, p.last_synced_at) AS context_ts,
            p.last_synced_at,
            p.external_row_key
           FROM raw.production_data p
             CROSS JOIN LATERAL unnest(ARRAY[NULLIF(btrim(p.loan_officer_id), ''::text), NULLIF(btrim(p.processor_id), ''::text), NULLIF(btrim(p.underwriter_id), ''::text), NULLIF(btrim(p.closer_id), ''::text), NULLIF(btrim(p.funder_id), ''::text)]) role_user_id(role_user_id)
          WHERE role_user_id.role_user_id IS NOT NULL
        ), latest_context AS (
         SELECT DISTINCT ON (rc.user_id) rc.user_id,
            rc.division_id,
            rc.branch_id
           FROM role_context rc
          ORDER BY rc.user_id, rc.context_ts DESC NULLS LAST, rc.last_synced_at DESC NULLS LAST, rc.external_row_key DESC
        ), division_lookup AS (
         SELECT DISTINCT ON ((NULLIF(btrim(d.division_id), ''::text))) NULLIF(btrim(d.division_id), ''::text) AS division_id,
            NULLIF(btrim(d.division_name), ''::text) AS division_name
           FROM raw.divisions d
          WHERE NULLIF(btrim(d.division_id), ''::text) IS NOT NULL
          ORDER BY (NULLIF(btrim(d.division_id), ''::text)), d.last_synced_at DESC NULLS LAST, d.external_row_key DESC
        ), branch_lookup AS (
         SELECT DISTINCT ON ((NULLIF(btrim(b.branch_id), ''::text))) NULLIF(btrim(b.branch_id), ''::text) AS branch_id,
            NULLIF(btrim(b.branch_name), ''::text) AS branch_name
           FROM raw.branches b
          WHERE NULLIF(btrim(b.branch_id), ''::text) IS NOT NULL
          ORDER BY (NULLIF(btrim(b.branch_id), ''::text)), b.last_synced_at DESC NULLS LAST, b.external_row_key DESC
        )
 SELECT e.user_id,
    COALESCE(e.user_name, 'Employee '::text || e.user_id) AS user_name,
    e.user_email,
    e.default_role,
    e.raw_payload,
    lc.division_id AS context_division_id,
    dl.division_name AS context_division_name,
    lc.branch_id AS context_branch_id,
    bl.branch_name AS context_branch_name
   FROM employees_latest e
     LEFT JOIN latest_context lc ON lc.user_id = e.user_id
     LEFT JOIN division_lookup dl ON dl.division_id = lc.division_id
     LEFT JOIN branch_lookup bl ON bl.branch_id = lc.branch_id
  ORDER BY (COALESCE(e.user_name, e.user_id));

alter view data.employee_directory_rows set (security_invoker = true);
revoke all on data.employee_directory_rows from public, anon;
grant select on data.employee_directory_rows to authenticated, service_role;

drop function if exists data.refresh_employee_latest_context();
drop function if exists app_private.refresh_employee_latest_context();
drop function if exists app_private.payload_first_text(jsonb, text[]);
drop table if exists raw.employee_latest_context;

-- The migration file ships with the app change. Reverting that commit removes
-- the file while this version is still recorded. The next
-- `supabase db push --linked --include-all` then stops. Delete the history
-- row in this same transaction. Skip databases that have no Supabase history.
do $$
begin
  if pg_catalog.to_regclass('supabase_migrations.schema_migrations') is not null then
    delete from supabase_migrations.schema_migrations
    where version = '202612040005';
  end if;
end $$;

commit;
