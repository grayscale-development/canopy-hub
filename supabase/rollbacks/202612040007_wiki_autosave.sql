-- Manual rollback for 202612040007_wiki_autosave.sql.
-- deploy.yml only pushes forward. Revert the app change, then run this as the
-- database owner. Revision rows remain. Bodies updated in place stay at their
-- latest coalesced text; earlier keystrokes were never separate rows.

drop trigger if exists trg_wiki_nodes_bump_content_version on public.wiki_nodes;

drop function if exists public.autosave_wiki_page(uuid, bigint, jsonb, text, uuid);
drop function if exists public.list_wiki_pages_needing_reindex(integer);
drop function if exists app_private.autosave_wiki_page(uuid, bigint, jsonb, text, uuid);
drop function if exists app_private.wiki_revision_is_referenced(uuid);
drop function if exists app_private.list_wiki_pages_needing_reindex(integer);
drop function if exists app_private.bump_wiki_content_version();

alter table public.wiki_page_revisions drop column if exists editor_session_id;
alter table public.wiki_page_revisions drop column if exists updated_at;
alter table public.wiki_nodes drop column if exists knowledge_indexed_at;
alter table public.wiki_nodes drop column if exists indexed_content_version;
alter table public.wiki_nodes drop column if exists content_version;
