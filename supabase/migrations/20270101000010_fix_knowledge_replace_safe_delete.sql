-- Keep full-corpus replacement compatible with safe-update protections by
-- making the intentional whole-table delete predicate explicit.
create or replace function public.replace_knowledge_chunks(chunks jsonb)
returns integer
language plpgsql
security invoker
set search_path = public
as $$
declare
  inserted_count integer;
begin
  if chunks is null or jsonb_typeof(chunks) <> 'array' then
    raise exception 'chunks must be a JSON array';
  end if;

  if exists (
    select 1
    from jsonb_to_recordset(chunks) as x(visibility text, status text, category text)
    where x.visibility is distinct from 'customer'
       or x.status is distinct from 'active'
       or x.category is null
       or x.category = 'internal'
  ) then
    raise exception 'replace_knowledge_chunks accepts only active customer-visible non-internal chunks';
  end if;

  delete from public.knowledge_chunks where id is not null;

  insert into public.knowledge_chunks
    (source_file, section, category, visibility, status, effective_date, content, content_hash, embedding)
  select
    x.source_file,
    x.section,
    x.category,
    'customer'::knowledge_visibility,
    'active'::knowledge_status,
    x.effective_date::date,
    x.content,
    x.content_hash,
    x.embedding::vector(1536)
  from jsonb_to_recordset(chunks) as x(
    source_file text,
    section text,
    category text,
    effective_date text,
    content text,
    content_hash text,
    embedding text
  )
  where x.source_file is not null and x.content is not null and x.embedding is not null;

  get diagnostics inserted_count = row_count;

  if inserted_count <> jsonb_array_length(chunks) then
    raise exception 'inserted % of % knowledge chunks; rolling back', inserted_count, jsonb_array_length(chunks);
  end if;

  return inserted_count;
end;
$$;

revoke all on function public.replace_knowledge_chunks(jsonb)
  from public, anon, authenticated;
grant execute on function public.replace_knowledge_chunks(jsonb)
  to service_role;

notify pgrst, 'reload schema';
