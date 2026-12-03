# Department dashboard snapshot (draft)

Draft only. Do not publish this page to the wiki and do not bump the version until the release owner includes it in a release.

Processing and Underwriting stay on the last report that finished building. The page shows when that report was updated, in America/Phoenix. If the morning build fails, yesterday's numbers stay up through the next business day (Monday through Friday; a Friday report stays up through Monday). After that, the page keeps its frame and says the report is delayed, including when it was last updated. It does not keep showing those old numbers. If no report has been built yet, the page says it is not ready instead of a red error.

The event list, for people who can view it, loads on its own. A slow event list does not blank the summary.

Morning sync writes less log data, so a log problem no longer fails the production-data sync. The first sync after this change rewrites each synced table once, because the change detector now ignores fields that change every day without a business change. Later mornings skip rows that did not change.
