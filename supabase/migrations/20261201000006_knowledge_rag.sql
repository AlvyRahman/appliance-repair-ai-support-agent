-- Knowledge RAG functions (CORE_CHECKLIST 3.3 & 3.4; DB_DESIGN 4.6; ARCHITECTURE 6).
-- Vector index and hash-based upserts are intentionally omitted per CORE_CHECKLIST Postponed items.
-- All access is via service_role from Next.js server code; anon/authenticated/PUBLIC cannot execute.

-- 1. Similarity search strictly limited to active, customer-visible chunks with embeddings.
create or replace function search_knowledge_chunks(
  query_embedding vector(1536),
  match_count integer default 5,
  min_similarity double precision default 0.5
)
returns table (
  id bigint,
  source_file text,
  section text,
  category text,
  visibility knowledge_visibility,
  status knowledge_status,
  effective_date date,
  content text,
  similarity double precision
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    kc.id,
    kc.source_file,
    kc.section,
    kc.category,
    kc.visibility,
    kc.status,
    kc.effective_date,
    kc.content,
    (1 - (kc.embedding <=> query_embedding))::double precision as similarity
  from public.knowledge_chunks kc
  where kc.visibility = 'customer'
    and kc.status = 'active'
    and kc.embedding is not null
    and query_embedding is not null
    and (1 - (kc.embedding <=> query_embedding)) >= coalesce(min_similarity, 0.5)
  order by kc.embedding <=> query_embedding asc
  limit least(greatest(coalesce(match_count, 5), 1), 20);
$$;

revoke all on function search_knowledge_chunks(vector(1536), integer, double precision)
  from public, anon, authenticated;
grant execute on function search_knowledge_chunks(vector(1536), integer, double precision)
  to service_role;

-- 2. Atomic clear-and-reload of knowledge_chunks (CORE_CHECKLIST 3.3).
-- Refuses non-customer, non-active or internal rows at the database boundary as well.
create or replace function replace_knowledge_chunks(chunks jsonb)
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

  delete from public.knowledge_chunks;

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

revoke all on function replace_knowledge_chunks(jsonb)
  from public, anon, authenticated;
grant execute on function replace_knowledge_chunks(jsonb)
  to service_role;

notify pgrst, 'reload schema';
