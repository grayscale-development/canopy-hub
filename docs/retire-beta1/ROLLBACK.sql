-- Restore the beta.1 permission, its holders, and the ten production function bodies.
--
-- The function bodies below are the production pg_get_functiondef output captured
-- 4 Dec 2026, verbatim. The backup table is left in place.
--
-- Run with: psql "$DATABASE_URL" -v ON_ERROR_STOP=1 -f docs/retire-beta1/ROLLBACK.sql

begin;

insert into public.permissions (name, code)
values ('Beta 1', 'beta.1')
on conflict (code) do update
set name = excluded.name;

insert into public.user_permissions (user_id, permission_id, created_at)
select b.user_id, p.id, coalesce(b.granted_at, now())
from app_private.beta1_holders_backup_20261204 b
join public.permissions p on p.code = 'beta.1'
on conflict (user_id, permission_id) do nothing;

-- app_private.apply_identical_wiki_alert(p_alert_id uuid)
CREATE OR REPLACE FUNCTION app_private.apply_identical_wiki_alert(p_alert_id uuid)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := auth.uid();
  v_alert public.wiki_alerts%rowtype;
  v_target uuid;
  v_canonical uuid;
begin
  if v_user is null or not public.user_has_permission_code(v_user, 'wiki.manage')
    or not public.user_has_permission_code(v_user, 'beta.1') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  select * into v_alert from public.wiki_alerts where id = p_alert_id for update;
  if not found or v_alert.status <> 'open' or v_alert.recommendation->>'version' is distinct from '2'
    or v_alert.recommendation->>'kind' is distinct from 'identical' then
    raise exception 'stale_alert';
  end if;
  v_target := (v_alert.recommendation->>'targetPageId')::uuid;
  v_canonical := (v_alert.recommendation->>'canonicalPageId')::uuid;
  if v_target is null or v_canonical is null or v_target = v_canonical
    or v_target not in (v_alert.page_id, v_alert.other_page_id)
    or v_canonical not in (v_alert.page_id, v_alert.other_page_id) then
    raise exception 'stale_alert';
  end if;
  perform 1 from public.wiki_nodes where id in (v_target, v_canonical) order by id for update;
  if not exists (select 1 from public.wiki_nodes where id = v_target and type = 'page'
    and status <> 'archived' and current_revision_id::text = v_alert.recommendation->>'baseRevisionId')
    or not exists (select 1 from public.wiki_nodes where id = v_canonical and type = 'page'
    and status <> 'archived' and current_revision_id::text = v_alert.recommendation->>'canonicalRevisionId') then
    raise exception 'stale_revision';
  end if;
  -- An archived ancestor makes either page ineligible.
  if exists (with recursive ancestors as (
    select id, parent_id, status, array[id] as visited from public.wiki_nodes where id in (v_target, v_canonical)
    union all
    select n.id, n.parent_id, n.status, a.visited || n.id from public.wiki_nodes n
    join ancestors a on n.id = a.parent_id where not n.id = any(a.visited)
  ) select 1 from ancestors where status = 'archived') then
    raise exception 'stale_revision';
  end if;
  update public.wiki_nodes set status = 'archived', updated_by = v_user where id = v_target;
  update public.knowledge_sources set status = 'archived', last_indexed_at = now()
    where source_type = 'wiki_page' and source_id = v_target::text;
  update public.wiki_alerts set status = 'applied', applied_by = v_user, applied_at = now() where id = p_alert_id;
  -- Other pairs involving this now-archived page no longer need review.
  update public.wiki_alerts set status = 'dismissed', dismissed_by = v_user, dismissed_at = now()
    where status = 'open' and (page_id = v_target or other_page_id = v_target);
end;
$function$
;

revoke all on function app_private.apply_identical_wiki_alert(p_alert_id uuid) from public, anon;
grant execute on function app_private.apply_identical_wiki_alert(p_alert_id uuid) to authenticated;
grant execute on function app_private.apply_identical_wiki_alert(p_alert_id uuid) to service_role;
grant execute on function app_private.apply_identical_wiki_alert(p_alert_id uuid) to postgres;

-- app_private.apply_milo_edit(p_thread_id uuid, p_message_id uuid, p_card_id text, p_action text, p_page_url text)
CREATE OR REPLACE FUNCTION app_private.apply_milo_edit(p_thread_id uuid, p_message_id uuid, p_card_id text, p_action text, p_page_url text)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user uuid := auth.uid();
  v_proposal public.milo_edit_proposals%rowtype;
  v_metadata jsonb;
  v_card jsonb;
  v_revision uuid;
  v_previous public.wiki_page_revisions%rowtype;
  v_note text;
  v_base uuid;
begin
  if v_user is null or not public.user_has_permission_code(v_user, 'beta.1')
    or not public.user_has_permission_code(v_user, 'wiki.manage') then
    raise exception 'forbidden' using errcode = '42501';
  end if;
  if p_action is null or p_action not in ('approve', 'undo') or p_page_url is null
    or p_page_url !~ '^/wiki/[0-9]+(/[0-9]+)*$' or p_card_id is null then
    raise exception 'invalid_action' using errcode = '22023';
  end if;
  -- Serialize each user's writes so concurrent requests cannot bypass the limit.
  perform pg_advisory_xact_lock(hashtextextended(v_user::text, 76));
  if (select count(*) from public.milo_edit_audit where user_id = v_user and created_at > now() - interval '1 minute') >= 10 then
    raise exception 'rate_limited' using errcode = 'P0001';
  end if;
  select * into v_proposal from public.milo_edit_proposals
    where message_id = p_message_id and thread_id = p_thread_id and user_id = v_user for update;
  if not found then raise exception 'proposal_not_found' using errcode = 'P0002'; end if;
  select m.metadata into v_metadata from public.ai_chat_messages m
    join public.ai_chat_threads t on t.id = m.thread_id
    where m.id = p_message_id and m.thread_id = p_thread_id and m.user_id = v_user
      and m.role = 'assistant' and t.user_id = v_user for update of m;
  if not found then raise exception 'proposal_not_found' using errcode = 'P0002'; end if;
  -- Keep the page and its ancestors stable until the revision is committed.
  perform n.id from public.wiki_nodes n where n.id in (
    with recursive ancestors as (
      select id, parent_id from public.wiki_nodes where id = v_proposal.node_id
      union
      select parent.id, parent.parent_id from public.wiki_nodes parent join ancestors child on parent.id = child.parent_id
    ) select id from ancestors
  ) order by n.id for update;
  if not exists (select 1 from public.wiki_nodes n where n.id = v_proposal.node_id and n.type = 'page' and n.status <> 'archived')
    or not app_private.milo_can_access_wiki_node(v_proposal.node_id::text) then
    raise exception 'page_unavailable' using errcode = '42501';
  end if;
  if p_action = 'approve' then
    if v_proposal.applied_revision_id is not null or v_proposal.card->>'id' <> p_card_id
      or not exists (select 1 from jsonb_array_elements(coalesce(v_metadata->'cards', '[]'::jsonb)) c where c = v_proposal.card) then
      raise exception 'proposal_changed' using errcode = 'P0001';
    end if;
    if octet_length(v_proposal.card::text) > 1000000 or jsonb_typeof(v_proposal.card->'blocks') <> 'array'
      or length(coalesce(v_proposal.card->>'plain_text', '')) > 500000
      or length(coalesce(v_proposal.card->>'changeNote', '')) > 1000 then
      raise exception 'proposal_too_large' using errcode = '22023';
    end if;
    v_base := v_proposal.base_revision_id;
    v_revision := app_private.apply_wiki_reviewed_revision(v_proposal.node_id, v_base, v_proposal.card->'blocks', v_proposal.card->>'plain_text', v_proposal.card->>'changeNote', null, null);
    update public.milo_edit_proposals set applied_revision_id = v_revision where message_id = p_message_id;
    v_card := jsonb_build_object('type', 'applied-edit', 'id', p_card_id, 'pageTitle', v_proposal.card->>'pageTitle', 'url', p_page_url, 'summary', coalesce(v_proposal.card->>'summary', 'Page updated.'), 'undoAvailable', true);
  else
    if v_proposal.applied_revision_id is null or v_proposal.undone_revision_id is not null or v_proposal.card->>'id' <> p_card_id then
      raise exception 'undo_unavailable' using errcode = 'P0001';
    end if;
    if v_proposal.base_revision_id is null then
      v_note := 'Restored empty page';
      v_previous.blocks := '[]'::jsonb;
      v_previous.plain_text := '';
    else
      select * into v_previous from public.wiki_page_revisions where id = v_proposal.base_revision_id and node_id = v_proposal.node_id;
      if not found then raise exception 'undo_unavailable' using errcode = 'P0001'; end if;
      v_note := 'Restored from ' || to_char(v_previous.created_at at time zone 'UTC', 'Mon FMDD, YYYY, FMHH12:MI AM') || ' UTC';
    end if;
    v_base := v_proposal.applied_revision_id;
    v_revision := app_private.apply_wiki_reviewed_revision(v_proposal.node_id, v_base, v_previous.blocks, v_previous.plain_text, v_note, null, null);
    update public.milo_edit_proposals set undone_revision_id = v_revision where message_id = p_message_id;
    v_card := jsonb_build_object('type', 'applied-edit', 'id', p_card_id, 'pageTitle', v_proposal.card->>'pageTitle', 'url', p_page_url, 'summary', coalesce(v_proposal.card->>'summary', 'Page updated.'), 'undoAvailable', false, 'undone', true);
  end if;
  insert into public.milo_edit_audit(thread_id, message_id, user_id, node_id, base_revision_id, new_revision_id, action)
    values (p_thread_id, p_message_id, v_user, v_proposal.node_id, v_base, v_revision, p_action);
  update public.ai_chat_messages set metadata = (v_metadata - 'miloEdit') || jsonb_build_object('cards',
    (select jsonb_agg(case when c->>'id' = p_card_id then v_card else c end) from jsonb_array_elements(v_metadata->'cards') c))
    where id = p_message_id;
  return v_card;
end;
$function$
;

revoke all on function app_private.apply_milo_edit(p_thread_id uuid, p_message_id uuid, p_card_id text, p_action text, p_page_url text) from public, anon;
revoke all on function app_private.apply_milo_edit(p_thread_id uuid, p_message_id uuid, p_card_id text, p_action text, p_page_url text) from service_role;
grant execute on function app_private.apply_milo_edit(p_thread_id uuid, p_message_id uuid, p_card_id text, p_action text, p_page_url text) to authenticated;
grant execute on function app_private.apply_milo_edit(p_thread_id uuid, p_message_id uuid, p_card_id text, p_action text, p_page_url text) to postgres;

-- app_private.consume_wiki_tag_suggestion_rate()
CREATE OR REPLACE FUNCTION app_private.consume_wiki_tag_suggestion_rate()
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare v_requests integer; v_minute timestamptz := pg_catalog.date_trunc('minute', pg_catalog.now());
begin
  if auth.uid() is null or not public.user_has_permission_code(auth.uid(), 'wiki.manage')
    or not public.user_has_permission_code(auth.uid(), 'beta.1') then
    raise exception using errcode = '42501', message = 'wiki_manage_required';
  end if;
  insert into app_private.wiki_tag_suggestion_rate as r(actor_id, minute, requests)
  values (auth.uid(), v_minute, 1)
  on conflict (actor_id) do update set
    minute = v_minute,
    requests = case when r.minute = v_minute then r.requests + 1 else 1 end
  returning requests into v_requests;
  return v_requests <= 30;
end $function$
;

revoke all on function app_private.consume_wiki_tag_suggestion_rate() from public, anon;
grant execute on function app_private.consume_wiki_tag_suggestion_rate() to authenticated;
grant execute on function app_private.consume_wiki_tag_suggestion_rate() to service_role;
grant execute on function app_private.consume_wiki_tag_suggestion_rate() to postgres;

-- app_private.milo_can_access_wiki_node(target_id text)
CREATE OR REPLACE FUNCTION app_private.milo_can_access_wiki_node(target_id text)
 RETURNS boolean
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with recursive ancestors as (
    select id, parent_id, status, array[id] as visited
    from public.wiki_nodes where id::text = target_id
    union all
    select n.id, n.parent_id, n.status, a.visited || n.id
    from public.wiki_nodes n join ancestors a on n.id = a.parent_id
    where not n.id = any(a.visited)
  )
  select auth.uid() is not null
    and public.user_has_permission_code(auth.uid(), 'beta.1')
    and exists (select 1 from ancestors where parent_id is null)
    and not exists (select 1 from ancestors where status = 'archived')
    and (
      public.user_has_permission_code(auth.uid(), 'wiki.manage')
      or app_private.wiki_node_is_visible_to_viewer(target_id::uuid)
    );
$function$
;

revoke all on function app_private.milo_can_access_wiki_node(target_id text) from public, anon;
grant execute on function app_private.milo_can_access_wiki_node(target_id text) to authenticated;
grant execute on function app_private.milo_can_access_wiki_node(target_id text) to service_role;
grant execute on function app_private.milo_can_access_wiki_node(target_id text) to postgres;

-- app_private.milo_gap_counts()
CREATE OR REPLACE FUNCTION app_private.milo_gap_counts()
 RETURNS TABLE(page_id uuid, page_title text, question_count bigint)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is null
    or not public.user_has_permission_code(auth.uid(), 'settings.access')
    or not public.user_has_permission_code(auth.uid(), 'ai.settings.access')
    or not public.user_has_permission_code(auth.uid(), 'beta.1')
    or not public.user_has_permission_code(auth.uid(), 'wiki.manage') then
    raise exception using errcode = '42501', message = 'milo_feedback_access_required';
  end if;

  return query
    select closest.id, coalesce(closest.title, 'No matching page'), count(*)
    from public.ai_chat_messages m
    left join lateral (
      select n.id, n.title
      from public.ai_chat_citations c
      join public.knowledge_sources s on s.id = c.knowledge_source_id and s.source_type = 'wiki_page'
      join public.wiki_nodes n on n.id::text = s.source_id and n.type = 'page'
      where c.message_id = m.id
      -- Citations created in the same batch can share a timestamp; page ID
      -- provides a consistent topic when their retrieval order is unavailable.
      order by c.created_at, n.id, c.id
      limit 1
    ) closest on true
    where m.role = 'assistant' and m.metadata->'abstained' = 'true'::jsonb
    group by closest.id, closest.title
    order by count(*) desc, coalesce(closest.title, 'No matching page');
end;
$function$
;

revoke all on function app_private.milo_gap_counts() from public, anon;
revoke all on function app_private.milo_gap_counts() from service_role;
grant execute on function app_private.milo_gap_counts() to authenticated;
grant execute on function app_private.milo_gap_counts() to postgres;

-- app_private.milo_visible_non_storage_source_ids()
CREATE OR REPLACE FUNCTION app_private.milo_visible_non_storage_source_ids()
 RETURNS uuid[]
 LANGUAGE sql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
  with recursive
  permissions as materialized (
    select auth.uid() as uid,
      app_private.user_has_permission_code(auth.uid(), 'beta.1') as beta,
      app_private.user_has_permission_code(auth.uid(), 'wiki.manage') as wiki_manage,
      app_private.user_has_permission_code(auth.uid(), 'settings.access') as settings_access,
      app_private.user_has_permission_code(auth.uid(), 'permissions.access') as permissions_access,
      app_private.user_has_permission_code(auth.uid(), 'ai.settings.access') as ai_access,
      app_private.user_has_permission_code(auth.uid(), 'advanced-settings.access') as advanced_access
  ),
  rooted as (
    select id from public.wiki_nodes where parent_id is null and status <> 'archived'
    union
    select child.id from public.wiki_nodes child join rooted parent on child.parent_id = parent.id
    where child.status <> 'archived'
  ),
  published_ancestors as (
    select id, parent_id from public.wiki_nodes
    where type = 'page' and status = 'published'
    union
    select parent.id, parent.parent_id from public.wiki_nodes parent
    join published_ancestors child on child.parent_id = parent.id
    where parent.status <> 'archived'
  ),
  visible_nodes as materialized (
    select n.id from public.wiki_nodes n
    join rooted r on r.id = n.id
    cross join permissions p
    where p.uid is not null and p.beta
      and (p.wiki_manage or exists (select 1 from published_ancestors a where a.id = n.id))
  )
  select coalesce(array_agg(s.id), '{}'::uuid[])
  from public.knowledge_sources s
  cross join permissions p
  where p.uid is not null and s.status = 'active'
    and case
      when s.url = '/settings' or s.url like '/settings/%' then
        p.settings_access and case
          when s.url like '/settings/permissions%' then p.permissions_access
          when s.url like '/settings/ai%' then p.ai_access and p.beta
          when s.url like '/settings/advanced%' then p.advanced_access
          else true
        end
      when s.url = '/wiki' or s.url like '/wiki/%' then p.beta
      else true
    end
    and case s.source_type
      when 'wiki_page' then exists (select 1 from visible_nodes n where n.id::text = s.source_id)
      when 'wiki_asset' then exists (
        select 1 from public.wiki_assets a join visible_nodes n on n.id = a.node_id
        where a.id::text = s.source_id and a.status = 'active'
      )
      when 'support' then exists (select 1 from public.support_directory_sections d where d.id::text = s.source_id)
      when 'site' then s.url in (
        '/home', '/reports', '/pipeline', '/department-directory', '/people',
        '/branches', '/wiki', '/newsletters', '/bridge', '/file-viewer',
        '/reports/file-quality', '/reports/specialists-points', '/settings',
        '/settings/permissions', '/settings/ai', '/settings/advanced'
      )
      when 'report' then true
      when 'employee' then true
      when 'branch' then true
      else false
    end;
$function$
;

revoke all on function app_private.milo_visible_non_storage_source_ids() from public, anon;
grant execute on function app_private.milo_visible_non_storage_source_ids() to authenticated;
grant execute on function app_private.milo_visible_non_storage_source_ids() to service_role;
grant execute on function app_private.milo_visible_non_storage_source_ids() to postgres;

-- app_private.record_wiki_tag_suggestion(p_event text)
CREATE OR REPLACE FUNCTION app_private.record_wiki_tag_suggestion(p_event text)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
begin
  if auth.uid() is null or not public.user_has_permission_code(auth.uid(), 'wiki.manage')
    or not public.user_has_permission_code(auth.uid(), 'beta.1') then
    raise exception using errcode = '42501', message = 'wiki_manage_required';
  end if;
  if p_event not in ('shown', 'accepted', 'ignored') then
    raise exception using errcode = '22023', message = 'invalid_suggestion_event';
  end if;
  insert into public.wiki_tag_audit(action, actor_id, details)
  values ('suggestion_' || p_event, auth.uid(), '{}'::jsonb);
end $function$
;

revoke all on function app_private.record_wiki_tag_suggestion(p_event text) from public, anon;
grant execute on function app_private.record_wiki_tag_suggestion(p_event text) to authenticated;
grant execute on function app_private.record_wiki_tag_suggestion(p_event text) to service_role;
grant execute on function app_private.record_wiki_tag_suggestion(p_event text) to postgres;

-- public.match_wiki_tags(query_embedding extensions.vector, match_threshold double precision, match_count integer)
CREATE OR REPLACE FUNCTION public.match_wiki_tags(query_embedding extensions.vector, match_threshold double precision DEFAULT 0.80, match_count integer DEFAULT 3)
 RETURNS TABLE(id uuid, name text, scope text, section_id uuid, section_name text, similarity double precision)
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select t.id, t.name, t.scope, t.section_id, n.title,
    1 - (t.embedding operator(extensions.<=>) query_embedding) as similarity
  from public.wiki_tags t
  left join public.milo_wiki_nodes n on n.id = t.section_id
  where auth.uid() is not null
    and public.user_has_permission_code(auth.uid(), 'beta.1')
    and (t.scope = 'global' or n.id is not null)
    and t.embedding is not null
    and 1 - (t.embedding operator(extensions.<=>) query_embedding) >= match_threshold
  order by t.embedding operator(extensions.<=>) query_embedding, t.id
  limit least(greatest(match_count, 1), 10);
$function$
;

revoke all on function public.match_wiki_tags(query_embedding extensions.vector, match_threshold double precision, match_count integer) from public, anon;
grant execute on function public.match_wiki_tags(query_embedding extensions.vector, match_threshold double precision, match_count integer) to authenticated;
grant execute on function public.match_wiki_tags(query_embedding extensions.vector, match_threshold double precision, match_count integer) to service_role;
grant execute on function public.match_wiki_tags(query_embedding extensions.vector, match_threshold double precision, match_count integer) to postgres;

-- public.milo_can_access_knowledge_source(source_type text, source_id text, source_url text, source_metadata jsonb)
CREATE OR REPLACE FUNCTION public.milo_can_access_knowledge_source(source_type text, source_id text, source_url text, source_metadata jsonb)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
  select auth.uid() is not null
    -- Settings page access is separate from edit/upload permissions.
    and case
      when source_url = '/settings' or source_url like '/settings/%' then
        public.user_has_permission_code(auth.uid(), 'settings.access')
        and case
          when source_url like '/settings/permissions%' then public.user_has_permission_code(auth.uid(), 'permissions.access')
          when source_url like '/settings/ai%' then public.user_has_permission_code(auth.uid(), 'ai.settings.access') and public.user_has_permission_code(auth.uid(), 'beta.1')
          when source_url like '/settings/advanced%' then public.user_has_permission_code(auth.uid(), 'advanced-settings.access')
          else true
        end
      when source_url = '/wiki' or source_url like '/wiki/%' then public.user_has_permission_code(auth.uid(), 'beta.1')
      else true
    end
    and case source_type
      when 'wiki_page' then public.milo_can_access_wiki_node(source_id)
      when 'wiki_asset' then exists (
        select 1 from public.wiki_assets a
        where a.id::text = source_id and a.status = 'active'
          and public.milo_can_access_wiki_node(a.node_id::text)
      )
      -- Invoker rights reuse the app's actual Storage object RLS checks.
      when 'newsletter' then exists (
        select 1 from storage.objects o where o.bucket_id = 'Newsletters' and o.name = source_id
      )
      when 'document' then exists (
        select 1 from storage.objects o
        where o.bucket_id = source_metadata->>'storageBucket'
          and o.name = source_metadata->>'storagePath'
      )
      when 'support' then exists (select 1 from public.support_directory_sections s where s.id::text = source_id)
      -- Only the current curated route catalog is eligible. Wiki and Settings
      -- still require the route permissions above; unknown routes fail closed.
      when 'site' then source_url in (
        '/home', '/reports', '/pipeline', '/department-directory', '/people',
        '/branches', '/wiki', '/newsletters', '/bridge', '/file-viewer',
        '/reports/file-quality', '/reports/specialists-points', '/settings',
        '/settings/permissions', '/settings/ai', '/settings/advanced'
      )
      when 'report' then true
      when 'employee' then true
      when 'branch' then true
      else false
    end;
$function$
;

revoke all on function public.milo_can_access_knowledge_source(source_type text, source_id text, source_url text, source_metadata jsonb) from public, anon;
grant execute on function public.milo_can_access_knowledge_source(source_type text, source_id text, source_url text, source_metadata jsonb) to authenticated;
grant execute on function public.milo_can_access_knowledge_source(source_type text, source_id text, source_url text, source_metadata jsonb) to service_role;
grant execute on function public.milo_can_access_knowledge_source(source_type text, source_id text, source_url text, source_metadata jsonb) to postgres;

-- public.restore_archived_wiki_folder(target_id uuid)
CREATE OR REPLACE FUNCTION public.restore_archived_wiki_folder(target_id uuid)
 RETURNS boolean
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare restored boolean;
begin
  if not public.user_has_permission_code(auth.uid(), 'wiki.manage')
     or not public.user_has_permission_code(auth.uid(), 'beta.1') then
    raise exception 'You do not have permission to manage the Wiki.';
  end if;
  perform pg_catalog.set_config('canopy.restore_wiki_folder', target_id::text, true);
  update public.wiki_nodes set status = 'published', updated_by = auth.uid()
    where id = target_id and type = 'folder' and status = 'archived'
      and not exists (
        with recursive ancestors as (
          select parent.parent_id, parent.status from public.wiki_nodes parent
            join public.wiki_nodes child on child.parent_id = parent.id where child.id = target_id
          union all
          select parent.parent_id, parent.status from public.wiki_nodes parent
            join ancestors on parent.id = ancestors.parent_id
        ) select 1 from ancestors where status = 'archived'
      )
    returning status = 'published' into restored;
  perform pg_catalog.set_config('canopy.restore_wiki_folder', '', true);
  return coalesce(restored, false);
end;
$function$
;

revoke all on function public.restore_archived_wiki_folder(target_id uuid) from public, anon;
grant execute on function public.restore_archived_wiki_folder(target_id uuid) to authenticated;
grant execute on function public.restore_archived_wiki_folder(target_id uuid) to service_role;
grant execute on function public.restore_archived_wiki_folder(target_id uuid) to postgres;

commit;
