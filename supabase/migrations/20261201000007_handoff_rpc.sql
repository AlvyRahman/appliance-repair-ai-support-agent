-- Atomic handoff creation + conversation status transition (CORE_CHECKLIST section 4).
-- Creates a handoff row and marks the conversation as handed_off in one transaction.

create or replace function public.create_handoff_and_mark_conversation(
  p_conversation_id uuid,
  p_reason_code text,
  p_reason text,
  p_summary text,
  p_customer_name text default null,
  p_customer_contact text default null
)
returns table (
  handoff_id uuid,
  conversation_id uuid,
  conversation_status conversation_status,
  reason_code text,
  status handoff_status,
  created_at timestamptz
)
language plpgsql
security invoker
set search_path = public
as $$
declare
  v_handoff handoffs%rowtype;
  v_status conversation_status;
begin
  if p_conversation_id is null then
    raise exception 'conversation_id is required';
  end if;
  if coalesce(trim(p_reason_code), '') = '' then
    raise exception 'reason_code is required';
  end if;
  if coalesce(trim(p_reason), '') = '' then
    raise exception 'reason is required';
  end if;
  if coalesce(trim(p_summary), '') = '' then
    raise exception 'summary is required';
  end if;
  if coalesce(trim(p_customer_name), '') = '' then
    raise exception 'customer_name is required';
  end if;
  if coalesce(trim(p_customer_contact), '') = '' then
    raise exception 'customer_contact is required';
  end if;

  select c.status into v_status
  from conversations c
  where c.id = p_conversation_id
  for update;

  if not found then
    raise exception 'conversation not found';
  end if;

  insert into handoffs (conversation_id, reason_code, reason, summary, status)
  values (
    p_conversation_id,
    trim(p_reason_code),
    trim(p_reason),
    trim(p_summary),
    'open'
  )
  returning * into v_handoff;

  update conversations
  set status = 'handed_off',
      customer_name = coalesce(conversations.customer_name, nullif(trim(p_customer_name), '')),
      customer_contact = coalesce(conversations.customer_contact, nullif(trim(p_customer_contact), '')),
      updated_at = now()
  where id = p_conversation_id
  returning conversations.status into v_status;

  return query
  select v_handoff.id, v_handoff.conversation_id, v_status, v_handoff.reason_code, v_handoff.status, v_handoff.created_at;
end;
$$;

revoke all on function public.create_handoff_and_mark_conversation(uuid, text, text, text, text, text) from PUBLIC;
revoke all on function public.create_handoff_and_mark_conversation(uuid, text, text, text, text, text) from anon;
revoke all on function public.create_handoff_and_mark_conversation(uuid, text, text, text, text, text) from authenticated;
grant execute on function public.create_handoff_and_mark_conversation(uuid, text, text, text, text, text) to service_role;
