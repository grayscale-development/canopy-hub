-- Retention cleanup and the dedicated prune can deadlock when both delete
-- row_ingest_log. Keep the policy row for the prune's retention_interval,
-- but let only raw.prune_row_ingest_log own direct log cleanup.
-- Rollback:
-- update raw.retention_policies set is_enabled = true where policy_key = 'row_ingest_log_90d';

update raw.retention_policies set is_enabled = false where policy_key = 'row_ingest_log_90d';
