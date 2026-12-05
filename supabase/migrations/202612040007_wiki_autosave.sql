-- Wiki editor autosave. Additive: a content version, in-place revision
-- coalescing, and a stale-reindex list. Does not redefine Milo, alert,
-- link-rewrite, or reviewed-revision functions.

alter table public.wiki_nodes
  add column if not exists content_version bigint not null default 0;

alter table public.wiki_nodes
  add column if not exists indexed_content_version bigint;

alter table public.wiki_nodes
  add column if not exists knowledge_indexed_at timestamptz;

alter table public.wiki_page_revisions
  add column if not exists editor_session_id uuid;

alter table public.wiki_page_revisions
  add column if not exists updated_at timestamptz;

create or replace function app_private.bump_wiki_content_version()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.current_revision_id is distinct from old.current_revision_id then
    new.content_version := old.content_version + 1;
  end if;
  return new;
end;
$$;

revoke all on function app_private.bump_wiki_content_version() from public, anon, authenticated;

drop trigger if exists trg_wiki_nodes_bump_content_version on public.wiki_nodes;
create trigger trg_wiki_nodes_bump_content_version
before update of current_revision_id on public.wiki_nodes
for each row execute function app_private.bump_wiki_content_version();

-- True when something else stored this revision id and assumes those bytes
-- stay put (Milo undo, link-rewrite rollback, an open identical-page alert).
create or replace function app_private.wiki_revision_is_referenced(p_revision_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select p_revision_id is not null
    and (
      exists (
        select 1 from public.milo_edit_proposals
        where base_revision_id = p_revision_id
           or applied_revision_id = p_revision_id
           or undone_revision_id = p_revision_id
      )
      or exists (
        select 1 from public.milo_edit_audit
        where base_revision_id = p_revision_id
           or new_revision_id = p_revision_id
      )
      or exists (
        select 1 from app_private.wiki_link_rewrite_audit
        where old_revision_id = p_revision_id
           or new_revision_id = p_revision_id
      )
      or exists (
        select 1 from app_private.wiki_link_rewrite_rollbacks
        where revision_id = p_revision_id
      )
      or exists (
        select 1 from public.wiki_alerts
        where status = 'open'
          and (
            recommendation->>'baseRevisionId' = p_revision_id::text
            or recommendation->>'canonicalRevisionId' = p_revision_id::text
          )
      )
    );
$$;

revoke all on function app_private.wiki_revision_is_referenced(uuid) from public, anon, authenticated;

create or replace function app_private.autosave_wiki_page(
  p_node_id uuid,
  p_expected_version bigint,
  p_blocks jsonb,
  p_plain_text text,
  p_editor_session_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_node public.wiki_nodes%rowtype;
  v_revision public.wiki_page_revisions%rowtype;
  v_has_revision boolean := false;
  v_coalesce boolean := false;
  v_revision_id uuid;
  v_version bigint;
begin
  if v_user is null or not public.user_has_permission_code(v_user, 'wiki.manage') then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'forbidden');
  end if;

  if p_node_id is null or p_expected_version is null or p_editor_session_id is null then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid');
  end if;

  select * into v_node
  from public.wiki_nodes
  where id = p_node_id
  for update;

  if not found or v_node.type is distinct from 'page' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'not_found');
  end if;

  if v_node.content_version is distinct from p_expected_version then
    return pg_catalog.jsonb_build_object(
      'ok', false,
      'code', 'conflict',
      'content_version', v_node.content_version,
      'revision_id', v_node.current_revision_id
    );
  end if;

  if p_blocks is null or pg_catalog.jsonb_typeof(p_blocks) is distinct from 'array' then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'invalid');
  end if;

  if pg_catalog.octet_length(p_blocks::text) > 33554432
     or pg_catalog.octet_length(coalesce(p_plain_text, '')) > 33554432 then
    return pg_catalog.jsonb_build_object('ok', false, 'code', 'too_large');
  end if;

  if v_node.current_revision_id is not null then
    select * into v_revision
    from public.wiki_page_revisions
    where id = v_node.current_revision_id
      and node_id = v_node.id;
    v_has_revision := found;
  end if;

  -- Window is from created_at, so a continuous session still cuts a new row
  -- every 10 minutes. In-place updates do not move current_revision_id, so
  -- the pointer trigger would not bump content_version; this statement does.
  v_coalesce := v_has_revision
    and v_revision.created_by = v_user
    and v_revision.editor_session_id = p_editor_session_id
    and v_revision.created_at >= pg_catalog.now() - interval '10 minutes'
    and not app_private.wiki_revision_is_referenced(v_revision.id);

  if v_coalesce then
    update public.wiki_page_revisions
    set blocks = p_blocks,
        plain_text = coalesce(p_plain_text, ''),
        updated_at = pg_catalog.now()
    where id = v_revision.id;

    update public.wiki_nodes
    set content_version = content_version + 1,
        updated_by = v_user
    where id = v_node.id
    returning content_version into v_version;

    return pg_catalog.jsonb_build_object(
      'ok', true,
      'content_version', v_version,
      'revision_id', v_revision.id,
      'coalesced', true
    );
  end if;

  insert into public.wiki_page_revisions (
    node_id, blocks, plain_text, change_note, created_by, editor_session_id
  ) values (
    v_node.id,
    p_blocks,
    coalesce(p_plain_text, ''),
    null,
    v_user,
    p_editor_session_id
  )
  returning id into v_revision_id;

  update public.wiki_nodes
  set current_revision_id = v_revision_id,
      updated_by = v_user
  where id = v_node.id
  returning content_version into v_version;

  return pg_catalog.jsonb_build_object(
    'ok', true,
    'content_version', v_version,
    'revision_id', v_revision_id,
    'coalesced', false
  );
end;
$$;

revoke all on function app_private.autosave_wiki_page(uuid, bigint, jsonb, text, uuid)
  from public, anon;
grant execute on function app_private.autosave_wiki_page(uuid, bigint, jsonb, text, uuid)
  to authenticated, service_role;

create or replace function public.autosave_wiki_page(
  p_node_id uuid,
  p_expected_version bigint,
  p_blocks jsonb,
  p_plain_text text,
  p_editor_session_id uuid
)
returns jsonb
language sql
security invoker
set search_path = ''
as $$
  select app_private.autosave_wiki_page(
    p_node_id,
    p_expected_version,
    p_blocks,
    p_plain_text,
    p_editor_session_id
  );
$$;

revoke all on function public.autosave_wiki_page(uuid, bigint, jsonb, text, uuid)
  from public, anon;
grant execute on function public.autosave_wiki_page(uuid, bigint, jsonb, text, uuid)
  to authenticated;

-- Fixed 2-minute idle gap so a caller cannot pass zero and index mid-keystroke.
create or replace function app_private.list_wiki_pages_needing_reindex(p_limit integer)
returns table (id uuid, content_version bigint)
language sql
stable
security definer
set search_path = ''
as $$
  select n.id, n.content_version
  from public.wiki_nodes n
  where n.type = 'page'
    and n.status <> 'archived'
    and n.content_version is distinct from coalesce(n.indexed_content_version, -1::bigint)
    and n.updated_at < pg_catalog.now() - interval '2 minutes'
  order by n.updated_at
  limit least(greatest(coalesce(p_limit, 20), 1), 20);
$$;

revoke all on function app_private.list_wiki_pages_needing_reindex(integer)
  from public, anon, authenticated;
grant execute on function app_private.list_wiki_pages_needing_reindex(integer)
  to service_role;

create or replace function public.list_wiki_pages_needing_reindex(p_limit integer)
returns table (id uuid, content_version bigint)
language sql
security invoker
set search_path = ''
as $$
  select id, content_version
  from app_private.list_wiki_pages_needing_reindex(p_limit);
$$;

revoke all on function public.list_wiki_pages_needing_reindex(integer)
  from public, anon, authenticated;
grant execute on function public.list_wiki_pages_needing_reindex(integer)
  to service_role;
