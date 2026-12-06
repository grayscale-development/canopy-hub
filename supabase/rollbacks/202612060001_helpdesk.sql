-- Local/demo rollback. This permanently deletes Help Desk data.
drop function if exists public.helpdesk_send_message(uuid, integer, text, text, uuid);
drop table if exists public.helpdesk_ai_corrections cascade;
drop table if exists public.helpdesk_ai_suggestions cascade;
drop table if exists public.helpdesk_messages cascade;
drop table if exists public.helpdesk_ticket_parts cascade;
drop table if exists public.helpdesk_tickets cascade;
drop table if exists public.helpdesk_department_members cascade;
drop table if exists public.helpdesk_departments cascade;
drop function if exists app_private.helpdesk_can_work(text);
delete from public.permissions where code in ('helpdesk.beta', 'helpdesk.agent', 'helpdesk.lead', 'helpdesk.admin');
