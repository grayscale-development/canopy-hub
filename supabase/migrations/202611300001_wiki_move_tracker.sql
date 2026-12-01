-- Wiki Move Tracker (milestone 1): items, append-only events, RLS, and
-- decide/reassign/undo RPCs. Additive. No UI.
--
-- Item `note` is the crawl/seed note (media kits, etc.). Decision notes live
-- in `decision_note` (and on events.note). Milestone 2 should keep that split
-- so a re-seed never overwrites a manager's Other-reason text.
--
-- Reason codes:
--   outdated            Outdated or no longer accurate
--   duplicate           Duplicate of another item
--   already_in_hub      Already covered in the Hub
--   not_used            Not used by the team anymore
--   belongs_elsewhere   Belongs somewhere else (not the wiki)
--   empty_or_broken     Empty folder or broken link
--   other               Other (decision_note required)

create table if not exists public.wiki_move_items (
  id uuid primary key default gen_random_uuid(),
  source_key text not null unique,
  source text not null check (source in ('training_wiki', 'canva_marketing', 'reverse_wiki')),
  title text not null,
  url text not null,
  item_type text not null,
  folder_path text,
  folder_id text,
  area text,
  old_pages text[] not null default '{}'::text[],
  old_page_urls text[] not null default '{}'::text[],
  unreadable text check (unreadable in ('no_access', 'not_crawled') or unreadable is null),
  note text,
  department_id uuid references public.support_directory_sections(id) on delete set null,
  department_title_snapshot text,
  seed_department_id uuid,
  department_source text not null default 'seed'
    check (department_source in ('seed', 'manual')),
  department_changed_by uuid references auth.users(id),
  department_changed_at timestamptz,
  status text not null default 'todo' check (status in ('todo', 'moved', 'not_needed')),
  hub_node_id uuid references public.wiki_nodes(id) on delete set null,
  reason text check (
    reason is null or reason in (
      'outdated',
      'duplicate',
      'already_in_hub',
      'not_used',
      'belongs_elsewhere',
      'empty_or_broken',
      'other'
    )
  ),
  decision_note text,
  decided_by uuid references auth.users(id),
  decided_at timestamptz,
  version integer not null default 1 check (version >= 1),
  needs_recheck boolean not null default false,
  seen_in_crawl_at timestamptz,
  missing_from_crawl boolean not null default false,
  constraint wiki_move_items_url_check check (
    url ~ '^https://(drive|docs|sites)\.google\.com/|^https://(www\.)?youtube\.com/|^https://youtu\.be/|^https://forms\.gle/|^https://(www\.)?canva\.com/|^https://canva\.link/|^https://canopymortgage\.my\.canva\.site/|^https://(www\.)?loom\.com/'
  ),
  constraint wiki_move_items_todo_no_decision check (
    status <> 'todo' or (
      hub_node_id is null
      and reason is null
      and decision_note is null
      and decided_by is null
      and decided_at is null
    )
  ),
  constraint wiki_move_items_not_needed_reason check (
    status <> 'not_needed' or reason is not null
  ),
  constraint wiki_move_items_moved_no_reason check (
    status <> 'moved' or reason is null
  ),
  constraint wiki_move_items_not_needed_no_hub check (
    status <> 'not_needed' or hub_node_id is null
  ),
  constraint wiki_move_items_done_decided check (
    status = 'todo' or (decided_by is not null and decided_at is not null)
  ),
  constraint wiki_move_items_other_note check (
    reason is distinct from 'other'
    or (decision_note is not null and char_length(btrim(decision_note)) > 0)
  ),
  constraint wiki_move_items_decision_note_len check (
    decision_note is null or char_length(decision_note) <= 1000
  )
);

create index if not exists wiki_move_items_department_status_idx
  on public.wiki_move_items (department_id, status);
create index if not exists wiki_move_items_source_idx
  on public.wiki_move_items (source);

create table if not exists public.wiki_move_events (
  id uuid primary key default gen_random_uuid(),
  item_id uuid not null references public.wiki_move_items(id) on delete cascade,
  action text not null check (
    action in ('moved', 'not_needed', 'reopened', 'reassigned', 'undo')
  ),
  reason text,
  note text,
  hub_node_id uuid references public.wiki_nodes(id) on delete set null,
  from_department_id uuid references public.support_directory_sections(id) on delete set null,
  to_department_id uuid references public.support_directory_sections(id) on delete set null,
  from_title text,
  to_title text,
  actor uuid not null references auth.users(id),
  created_at timestamptz not null default now()
);

alter table public.wiki_move_items enable row level security;
alter table public.wiki_move_events enable row level security;

drop policy if exists wiki_move_items_select_manage on public.wiki_move_items;
create policy wiki_move_items_select_manage
  on public.wiki_move_items
  for select
  to authenticated
  using (
    (select public.user_has_permission_code((select auth.uid()), 'wiki.manage'))
  );

drop policy if exists wiki_move_events_select_manage on public.wiki_move_events;
create policy wiki_move_events_select_manage
  on public.wiki_move_events
  for select
  to authenticated
  using (
    (select public.user_has_permission_code((select auth.uid()), 'wiki.manage'))
  );

revoke all on public.wiki_move_items from public, anon, authenticated;
grant select on public.wiki_move_items to authenticated;
grant select, insert, update, delete on public.wiki_move_items to service_role;

revoke all on public.wiki_move_events from public, anon, authenticated;
grant select on public.wiki_move_events to authenticated;
grant select, insert, update, delete on public.wiki_move_events to service_role;

create or replace function app_private.wiki_move_decide(
  p_item_id uuid,
  p_expected_version integer,
  p_action text,
  p_reason text default null,
  p_note text default null,
  p_hub_node_id uuid default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_item public.wiki_move_items%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
begin
  if v_user is null
    or not public.user_has_permission_code(v_user, 'wiki.manage')
  then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if p_action not in ('moved', 'not_needed', 'reopen') then
    raise exception 'invalid_action' using errcode = '22023';
  end if;

  if v_note is not null and char_length(v_note) > 1000 then
    raise exception 'note_too_long' using errcode = '22023';
  end if;

  select * into v_item
  from public.wiki_move_items
  where id = p_item_id
  for update;

  if not found then
    raise exception 'item_not_found' using errcode = 'P0002';
  end if;

  if v_item.version is distinct from p_expected_version then
    raise exception 'This changed since; use Change.' using errcode = 'P0001';
  end if;

  if p_action = 'reopen' then
    if v_item.status = 'todo' then
      raise exception 'already_todo' using errcode = '22023';
    end if;
    if v_reason is not null or v_note is not null or p_hub_node_id is not null then
      raise exception 'invalid_action' using errcode = '22023';
    end if;

    update public.wiki_move_items
    set status = 'todo',
        hub_node_id = null,
        reason = null,
        decision_note = null,
        decided_by = null,
        decided_at = null,
        needs_recheck = false,
        version = v_item.version + 1
    where id = v_item.id;

    insert into public.wiki_move_events (item_id, action, actor)
    values (v_item.id, 'reopened', v_user);

    return v_item.version + 1;
  end if;

  if p_action = 'moved' then
    if v_reason is not null then
      raise exception 'invalid_reason' using errcode = '22023';
    end if;
    if p_hub_node_id is not null then
      if not exists (
        select 1
        from public.wiki_nodes n
        where n.id = p_hub_node_id
          and n.type = 'page'
          and n.status is distinct from 'archived'
          and app_private.milo_can_access_wiki_node(p_hub_node_id::text)
      ) then
        raise exception 'hub_page_invalid' using errcode = '22023';
      end if;
    end if;

    update public.wiki_move_items
    set status = 'moved',
        hub_node_id = p_hub_node_id,
        reason = null,
        decision_note = v_note,
        decided_by = v_user,
        decided_at = now(),
        needs_recheck = false,
        version = v_item.version + 1
    where id = v_item.id;

    insert into public.wiki_move_events (
      item_id, action, note, hub_node_id, actor
    ) values (
      v_item.id, 'moved', v_note, p_hub_node_id, v_user
    );

    return v_item.version + 1;
  end if;

  -- not_needed
  if v_reason is null or v_reason not in (
    'outdated',
    'duplicate',
    'already_in_hub',
    'not_used',
    'belongs_elsewhere',
    'empty_or_broken',
    'other'
  ) then
    raise exception 'invalid_reason' using errcode = '22023';
  end if;
  if v_reason = 'other' and v_note is null then
    raise exception 'note_required' using errcode = '22023';
  end if;
  if p_hub_node_id is not null then
    raise exception 'hub_page_invalid' using errcode = '22023';
  end if;

  update public.wiki_move_items
  set status = 'not_needed',
      hub_node_id = null,
      reason = v_reason,
      decision_note = v_note,
      decided_by = v_user,
      decided_at = now(),
      needs_recheck = false,
      version = v_item.version + 1
  where id = v_item.id;

  insert into public.wiki_move_events (
    item_id, action, reason, note, actor
  ) values (
    v_item.id, 'not_needed', v_reason, v_note, v_user
  );

  return v_item.version + 1;
end;
$$;

create or replace function app_private.wiki_move_reassign(
  p_item_id uuid,
  p_expected_version integer,
  p_to_department_id uuid,
  p_note text default null
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_item public.wiki_move_items%rowtype;
  v_note text := nullif(btrim(coalesce(p_note, '')), '');
  v_to_title text;
begin
  if v_user is null
    or not public.user_has_permission_code(v_user, 'wiki.manage')
  then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  if v_note is not null and char_length(v_note) > 1000 then
    raise exception 'note_too_long' using errcode = '22023';
  end if;

  select * into v_item
  from public.wiki_move_items
  where id = p_item_id
  for update;

  if not found then
    raise exception 'item_not_found' using errcode = 'P0002';
  end if;

  if v_item.version is distinct from p_expected_version then
    raise exception 'This changed since; use Change.' using errcode = 'P0001';
  end if;

  if v_item.status is distinct from 'todo' then
    raise exception 'Only To do items can be sent to another team.' using errcode = '22023';
  end if;

  if p_to_department_id is not distinct from v_item.department_id then
    raise exception 'same_department' using errcode = '22023';
  end if;

  if p_to_department_id is not null then
    select s.title into v_to_title
    from public.support_directory_sections s
    where s.id = p_to_department_id
      and s.kind = 'department';
    if not found then
      raise exception 'invalid_department' using errcode = '22023';
    end if;
  end if;

  update public.wiki_move_items
  set department_id = p_to_department_id,
      department_title_snapshot = v_to_title,
      department_source = 'manual',
      department_changed_by = v_user,
      department_changed_at = now(),
      version = v_item.version + 1
  where id = v_item.id;

  insert into public.wiki_move_events (
    item_id,
    action,
    note,
    from_department_id,
    to_department_id,
    from_title,
    to_title,
    actor
  ) values (
    v_item.id,
    'reassigned',
    v_note,
    v_item.department_id,
    p_to_department_id,
    v_item.department_title_snapshot,
    v_to_title,
    v_user
  );

  return v_item.version + 1;
end;
$$;

create or replace function app_private.wiki_move_undo(
  p_item_id uuid,
  p_event_id uuid,
  p_expected_version integer
)
returns integer
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_user uuid := auth.uid();
  v_item public.wiki_move_items%rowtype;
  v_event public.wiki_move_events%rowtype;
  v_latest uuid;
  v_restore_source text;
begin
  if v_user is null
    or not public.user_has_permission_code(v_user, 'wiki.manage')
  then
    raise exception 'forbidden' using errcode = '42501';
  end if;

  select * into v_item
  from public.wiki_move_items
  where id = p_item_id
  for update;

  if not found then
    raise exception 'item_not_found' using errcode = 'P0002';
  end if;

  if v_item.version is distinct from p_expected_version then
    raise exception 'This changed since; use Change.' using errcode = 'P0001';
  end if;

  select * into v_event
  from public.wiki_move_events
  where id = p_event_id
    and item_id = p_item_id;

  if not found then
    raise exception 'This changed since; use Change.' using errcode = 'P0001';
  end if;

  if v_event.actor is distinct from v_user then
    raise exception 'You can only undo your own action.' using errcode = '42501';
  end if;

  if v_event.action = 'undo' then
    raise exception 'This changed since; use Change.' using errcode = 'P0001';
  end if;

  select e.id into v_latest
  from public.wiki_move_events e
  where e.item_id = p_item_id
  order by e.created_at desc, e.id desc
  limit 1;

  if v_latest is distinct from p_event_id then
    raise exception 'This changed since; use Change.' using errcode = 'P0001';
  end if;

  if v_event.action in ('moved', 'not_needed') then
    update public.wiki_move_items
    set status = 'todo',
        hub_node_id = null,
        reason = null,
        decision_note = null,
        decided_by = null,
        decided_at = null,
        needs_recheck = false,
        version = v_item.version + 1
    where id = v_item.id;
  elsif v_event.action = 'reopened' then
    update public.wiki_move_items
    set status = coalesce(
          (select e.action
           from public.wiki_move_events e
           where e.item_id = v_item.id
             and e.action in ('moved', 'not_needed')
             and e.created_at < v_event.created_at
           order by e.created_at desc, e.id desc
           limit 1),
          'todo'
        ),
        hub_node_id = (
          select e.hub_node_id
          from public.wiki_move_events e
          where e.item_id = v_item.id
            and e.action in ('moved', 'not_needed')
            and e.created_at < v_event.created_at
          order by e.created_at desc, e.id desc
          limit 1
        ),
        reason = (
          select e.reason
          from public.wiki_move_events e
          where e.item_id = v_item.id
            and e.action in ('moved', 'not_needed')
            and e.created_at < v_event.created_at
          order by e.created_at desc, e.id desc
          limit 1
        ),
        decision_note = (
          select e.note
          from public.wiki_move_events e
          where e.item_id = v_item.id
            and e.action in ('moved', 'not_needed')
            and e.created_at < v_event.created_at
          order by e.created_at desc, e.id desc
          limit 1
        ),
        decided_by = (
          select e.actor
          from public.wiki_move_events e
          where e.item_id = v_item.id
            and e.action in ('moved', 'not_needed')
            and e.created_at < v_event.created_at
          order by e.created_at desc, e.id desc
          limit 1
        ),
        decided_at = (
          select e.created_at
          from public.wiki_move_events e
          where e.item_id = v_item.id
            and e.action in ('moved', 'not_needed')
            and e.created_at < v_event.created_at
          order by e.created_at desc, e.id desc
          limit 1
        ),
        needs_recheck = false,
        version = v_item.version + 1
    where id = v_item.id;
  elsif v_event.action = 'reassigned' then
    v_restore_source := case
      when v_event.from_department_id is not distinct from v_item.seed_department_id
        then 'seed'
      else 'manual'
    end;
    update public.wiki_move_items
    set department_id = v_event.from_department_id,
        department_title_snapshot = v_event.from_title,
        department_source = v_restore_source,
        department_changed_by = case
          when v_restore_source = 'seed' then null
          else v_item.department_changed_by
        end,
        department_changed_at = case
          when v_restore_source = 'seed' then null
          else v_item.department_changed_at
        end,
        version = v_item.version + 1
    where id = v_item.id;
  else
    raise exception 'This changed since; use Change.' using errcode = 'P0001';
  end if;

  insert into public.wiki_move_events (
    item_id,
    action,
    reason,
    note,
    hub_node_id,
    from_department_id,
    to_department_id,
    from_title,
    to_title,
    actor
  ) values (
    v_item.id,
    'undo',
    v_event.reason,
    v_event.note,
    v_event.hub_node_id,
    v_event.to_department_id,
    v_event.from_department_id,
    v_event.to_title,
    v_event.from_title,
    v_user
  );

  return v_item.version + 1;
end;
$$;

revoke all on function app_private.wiki_move_decide(uuid, integer, text, text, text, uuid)
  from public, anon, authenticated;
grant execute on function app_private.wiki_move_decide(uuid, integer, text, text, text, uuid)
  to authenticated, service_role;

revoke all on function app_private.wiki_move_reassign(uuid, integer, uuid, text)
  from public, anon, authenticated;
grant execute on function app_private.wiki_move_reassign(uuid, integer, uuid, text)
  to authenticated, service_role;

revoke all on function app_private.wiki_move_undo(uuid, uuid, integer)
  from public, anon, authenticated;
grant execute on function app_private.wiki_move_undo(uuid, uuid, integer)
  to authenticated, service_role;

create or replace function public.wiki_move_decide(
  p_item_id uuid,
  p_expected_version integer,
  p_action text,
  p_reason text default null,
  p_note text default null,
  p_hub_node_id uuid default null
)
returns integer
language sql
security invoker
set search_path = ''
as $$
  select app_private.wiki_move_decide(
    p_item_id,
    p_expected_version,
    p_action,
    p_reason,
    p_note,
    p_hub_node_id
  );
$$;

create or replace function public.wiki_move_reassign(
  p_item_id uuid,
  p_expected_version integer,
  p_to_department_id uuid,
  p_note text default null
)
returns integer
language sql
security invoker
set search_path = ''
as $$
  select app_private.wiki_move_reassign(
    p_item_id,
    p_expected_version,
    p_to_department_id,
    p_note
  );
$$;

create or replace function public.wiki_move_undo(
  p_item_id uuid,
  p_event_id uuid,
  p_expected_version integer
)
returns integer
language sql
security invoker
set search_path = ''
as $$
  select app_private.wiki_move_undo(
    p_item_id,
    p_event_id,
    p_expected_version
  );
$$;

revoke all on function public.wiki_move_decide(uuid, integer, text, text, text, uuid)
  from public, anon;
grant execute on function public.wiki_move_decide(uuid, integer, text, text, text, uuid)
  to authenticated;

revoke all on function public.wiki_move_reassign(uuid, integer, uuid, text)
  from public, anon;
grant execute on function public.wiki_move_reassign(uuid, integer, uuid, text)
  to authenticated;

revoke all on function public.wiki_move_undo(uuid, uuid, integer)
  from public, anon;
grant execute on function public.wiki_move_undo(uuid, uuid, integer)
  to authenticated;
