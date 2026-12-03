-- NEEDS SEPARATE OK
--
-- Not a migration. Do not move this file into supabase/migrations.
-- Deploy applies every file there with supabase db push. This file changes
-- autovacuum behavior on hot tables and stays here until Zach says to run it.
--
-- Run by hand, one statement at a time, against the database Zach names.
-- Do not run it as part of this branch's verification.

alter table raw.production_data set (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 1000,
  autovacuum_analyze_scale_factor = 0.02,
  autovacuum_analyze_threshold = 1000
);

alter table raw.processing_events set (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 1000,
  autovacuum_analyze_scale_factor = 0.02,
  autovacuum_analyze_threshold = 1000
);

alter table raw.underwriting_events set (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 1000,
  autovacuum_analyze_scale_factor = 0.02,
  autovacuum_analyze_threshold = 1000
);

alter table raw.row_ingest_log set (
  autovacuum_vacuum_scale_factor = 0.02,
  autovacuum_vacuum_threshold = 1000,
  autovacuum_analyze_scale_factor = 0.02,
  autovacuum_analyze_threshold = 1000
);
