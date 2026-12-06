-- Demo Help Desk. Sensitive ticket content belongs to a department part,
-- never to the shared ticket row.
insert into public.permissions (name, code) values
  ('Help Desk beta', 'helpdesk.beta'),
  ('Help Desk agent', 'helpdesk.agent'),
  ('Help Desk lead', 'helpdesk.lead'),
  ('Help Desk admin', 'helpdesk.admin')
on conflict (code) do nothing;

create table public.helpdesk_departments (
  code text primary key check (code in ('hr', 'it', 'finance')),
  name text not null
);

create table public.helpdesk_department_members (
  user_id uuid not null references auth.users(id) on delete cascade,
  department_code text not null references public.helpdesk_departments(code),
  primary key (user_id, department_code)
);

-- Only information common to all participating departments goes here.
create table public.helpdesk_tickets (
  id integer primary key,
  requester_name text not null,
  requester_email text not null,
  source text not null check (source in ('email', 'phone', 'api', 'web')),
  created_at timestamptz not null default now()
);

create table public.helpdesk_ticket_parts (
  id uuid primary key default gen_random_uuid(),
  ticket_id integer not null references public.helpdesk_tickets(id) on delete cascade,
  department_code text not null references public.helpdesk_departments(code),
  subject text not null,
  type text not null,
  status text not null default 'open' check (status in ('open', 'pending', 'on_hold', 'solved', 'closed')),
  priority text not null default 'normal' check (priority in ('low', 'normal', 'high', 'urgent')),
  assignee_id uuid references auth.users(id) on delete set null,
  assignee_name text,
  first_reply_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (ticket_id, department_code)
);
create index helpdesk_parts_department_idx on public.helpdesk_ticket_parts (department_code, ticket_id);

create table public.helpdesk_messages (
  id uuid primary key default gen_random_uuid(),
  part_id uuid not null references public.helpdesk_ticket_parts(id) on delete cascade,
  kind text not null check (kind in ('public_reply', 'internal_note', 'phone_log', 'system_event')),
  body text not null check (length(btrim(body)) between 1 and 10000),
  author_id uuid references auth.users(id) on delete set null,
  author_name text not null,
  created_at timestamptz not null default now(),
  unique (id, part_id)
);
create index helpdesk_messages_part_idx on public.helpdesk_messages (part_id, created_at, id);

create table public.helpdesk_ai_suggestions (
  id uuid primary key default gen_random_uuid(),
  part_id uuid not null references public.helpdesk_ticket_parts(id) on delete cascade,
  body text not null check (length(btrim(body)) between 1 and 10000),
  created_by uuid references auth.users(id) on delete set null,
  created_at timestamptz not null default now(),
  unique (id, part_id)
);
create index helpdesk_suggestions_part_idx on public.helpdesk_ai_suggestions (part_id, created_at desc);

create table public.helpdesk_ai_corrections (
  id uuid primary key default gen_random_uuid(),
  part_id uuid not null references public.helpdesk_ticket_parts(id) on delete cascade,
  suggestion_id uuid not null,
  message_id uuid not null,
  type text not null,
  subject text not null,
  requester_name text not null,
  suggestion_text text not null,
  sent_text text not null,
  author_id uuid references auth.users(id) on delete set null,
  author_name text not null,
  created_at timestamptz not null default now(),
  foreign key (suggestion_id, part_id) references public.helpdesk_ai_suggestions(id, part_id),
  foreign key (message_id, part_id) references public.helpdesk_messages(id, part_id) on delete cascade
);
create index helpdesk_corrections_part_idx on public.helpdesk_ai_corrections (part_id, created_at desc);

insert into public.helpdesk_departments (code, name) values
  ('hr', 'HR'), ('it', 'IT'), ('finance', 'Finance');

create function app_private.helpdesk_can_work(p_department text)
returns boolean language sql stable security definer set search_path = '' as $$
  select auth.uid() is not null
    and public.user_has_permission_code(auth.uid(), 'helpdesk.beta')
    and public.user_has_permission_code(auth.uid(), 'helpdesk.agent')
    and exists (
      select 1 from public.helpdesk_department_members m
      where m.user_id = auth.uid() and m.department_code = p_department
    );
$$;
revoke all on function app_private.helpdesk_can_work(text) from public, anon;
grant execute on function app_private.helpdesk_can_work(text) to authenticated;

alter table public.helpdesk_departments enable row level security;
alter table public.helpdesk_department_members enable row level security;
alter table public.helpdesk_tickets enable row level security;
alter table public.helpdesk_ticket_parts enable row level security;
alter table public.helpdesk_messages enable row level security;
alter table public.helpdesk_ai_suggestions enable row level security;
alter table public.helpdesk_ai_corrections enable row level security;

create policy helpdesk_departments_select on public.helpdesk_departments for select to authenticated
  using (app_private.helpdesk_can_work(code));
create policy helpdesk_members_select on public.helpdesk_department_members for select to authenticated
  using (user_id = (select auth.uid()) and app_private.helpdesk_can_work(department_code));
create policy helpdesk_parts_select on public.helpdesk_ticket_parts for select to authenticated
  using (app_private.helpdesk_can_work(department_code));
create policy helpdesk_parts_update on public.helpdesk_ticket_parts for update to authenticated
  using (app_private.helpdesk_can_work(department_code))
  with check (app_private.helpdesk_can_work(department_code));
create policy helpdesk_tickets_select on public.helpdesk_tickets for select to authenticated
  using (exists (select 1 from public.helpdesk_ticket_parts p where p.ticket_id = helpdesk_tickets.id));
create policy helpdesk_messages_select on public.helpdesk_messages for select to authenticated
  using (exists (select 1 from public.helpdesk_ticket_parts p where p.id = part_id));
create policy helpdesk_messages_insert on public.helpdesk_messages for insert to authenticated
  with check (author_id = (select auth.uid()) and kind in ('public_reply', 'internal_note')
    and exists (select 1 from public.helpdesk_ticket_parts p where p.id = part_id));
create policy helpdesk_suggestions_select on public.helpdesk_ai_suggestions for select to authenticated
  using (exists (select 1 from public.helpdesk_ticket_parts p where p.id = part_id));
create policy helpdesk_suggestions_insert on public.helpdesk_ai_suggestions for insert to authenticated
  with check (created_by = (select auth.uid())
    and exists (select 1 from public.helpdesk_ticket_parts p where p.id = part_id));
create policy helpdesk_corrections_select on public.helpdesk_ai_corrections for select to authenticated
  using (exists (select 1 from public.helpdesk_ticket_parts p where p.id = part_id));
create policy helpdesk_corrections_insert on public.helpdesk_ai_corrections for insert to authenticated
  with check (author_id = (select auth.uid())
    and exists (select 1 from public.helpdesk_ticket_parts p where p.id = part_id));

revoke all on public.helpdesk_departments, public.helpdesk_department_members,
  public.helpdesk_tickets, public.helpdesk_ticket_parts, public.helpdesk_messages,
  public.helpdesk_ai_suggestions, public.helpdesk_ai_corrections from public, anon, authenticated;
grant select on public.helpdesk_departments, public.helpdesk_department_members,
  public.helpdesk_tickets, public.helpdesk_ticket_parts, public.helpdesk_messages,
  public.helpdesk_ai_suggestions, public.helpdesk_ai_corrections to authenticated;
grant update (status, priority, type, assignee_id, assignee_name, first_reply_at, updated_at)
  on public.helpdesk_ticket_parts to authenticated;
grant insert on public.helpdesk_messages, public.helpdesk_ai_suggestions,
  public.helpdesk_ai_corrections to authenticated;
grant all on public.helpdesk_departments, public.helpdesk_department_members,
  public.helpdesk_tickets, public.helpdesk_ticket_parts, public.helpdesk_messages,
  public.helpdesk_ai_suggestions, public.helpdesk_ai_corrections to service_role;
