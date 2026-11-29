-- Knowledge Base: contextual retrieval (docs/OPEN_SOURCE_STUDY.md step 3, after the Claude cookbooks' "contextual embeddings").
--
-- Each passage gets a context line ("Title › Section › Subsection (part 3 of 12)") stored next to it. Keyword search
-- reads the line together with the passage, and new passages are embedded with it, so a passage like "Use 25 kg per
-- hectare" is found by "fertiliser in the Kaduna farm guide". Answers still quote only the passage itself.
-- Passages added before this get "Title (part n of m)".

alter table public.aro_kb_chunks add column if not exists context text not null default '' check (length(context) <= 400);

update public.aro_kb_chunks c
   set context = left(d.title, 200) || ' (part ' || (c.ord + 1) || ' of ' || d.chunk_count || ')'
  from public.aro_kb_documents d
 where d.id = c.doc_id and c.context = '';

-- The keyword index now covers the context line too.
drop index if exists public.aro_kb_chunks_tsv;
alter table public.aro_kb_chunks drop column tsv;
alter table public.aro_kb_chunks add column tsv tsvector generated always as (to_tsvector('simple', context || ' ' || content)) stored;
create index aro_kb_chunks_tsv on public.aro_kb_chunks using gin (tsv);

-- Passages may carry {content, context, embedding?}; without a context they get "Title (part n of m)".
create or replace function public.aro_kb_add(p_user text, p_title text, p_kind text, p_chars integer, p_chunks jsonb)
returns jsonb language plpgsql set search_path = public, extensions as $$
declare
  v_id uuid;
  v_count integer := jsonb_array_length(p_chunks);
  v_docs integer;
  v_chars bigint;
  v_chunks bigint;
  v_embedded boolean := coalesce((select bool_and(c ? 'embedding') from jsonb_array_elements(p_chunks) c), false);
begin
  if v_count = 0 then return jsonb_build_object('error', 'The document has no text.'); end if;
  select count(*), coalesce(sum(chars), 0), coalesce(sum(chunk_count), 0) into v_docs, v_chars, v_chunks
    from aro_kb_documents where user_id = p_user;
  if v_docs >= 200 then return jsonb_build_object('error', 'Your Knowledge Base is full (200 documents). Delete some first.'); end if;
  if v_chars + p_chars > 20000000 or v_chunks + v_count > 20000 then
    return jsonb_build_object('error', 'Your Knowledge Base is full. Delete some documents first.');
  end if;
  insert into aro_kb_documents (user_id, title, kind, chars, chunk_count, embedded)
  values (p_user, left(p_title, 200), p_kind, p_chars, v_count, v_embedded)
  returning id into v_id;
  insert into aro_kb_chunks (doc_id, user_id, ord, content, context, embedding)
  select v_id, p_user, (c.ord - 1)::integer, c.value->>'content',
         left(coalesce(nullif(c.value->>'context', ''), left(p_title, 200) || ' (part ' || c.ord || ' of ' || v_count || ')'), 400),
         case when c.value ? 'embedding' then (c.value->>'embedding')::vector(1024) end
    from jsonb_array_elements(p_chunks) with ordinality as c(value, ord);
  return jsonb_build_object('id', v_id, 'chunks', v_count, 'embedded', v_embedded);
end $$;

create or replace function public.aro_kb_search(
  p_user text, p_query text, p_terms jsonb, p_embedding text default null, p_docs jsonb default null, p_limit integer default 12)
returns jsonb language plpgsql stable set search_path = public, extensions as $$
declare
  q tsquery;
  v vector(1024);
  docs uuid[] := case when jsonb_typeof(p_docs) = 'array' then array(select jsonb_array_elements_text(p_docs)::uuid) end;
begin
  q := aro_terms_query(p_terms);
  if p_embedding is not null then v := p_embedding::vector(1024); end if;
  return coalesce((
    with mine as (
      select c.id, c.doc_id, c.ord, c.content, c.context, c.tsv, c.embedding
        from aro_kb_chunks c
       where c.user_id = p_user and (docs is null or c.doc_id = any (docs))
    ),
    lex as (
      select id, row_number() over (order by ts_rank_cd(tsv, q, 32) desc, id) as r
        from mine where q is not null and tsv @@ q
       order by r limit 30
    ),
    tri as (
      select id, row_number() over (order by word_similarity(p_query, content) desc, id) as r
        from mine where length(p_query) >= 3 and p_query <% content
       order by r limit 30
    ),
    vec as (
      select id, row_number() over (order by embedding <=> v, id) as r, 1 - (embedding <=> v) as cosine
        from mine where v is not null and embedding is not null
       order by embedding <=> v limit 30
    ),
    fused as (
      select id, sum(1.0 / (60 + r)) as score, max(cosine) as cosine
        from (select id, r, null::float8 as cosine from lex
              union all select id, r, null from tri
              union all select id, r, cosine from vec) all_hits
       group by id
    )
    select jsonb_agg(jsonb_build_object(
      'id', m.id, 'doc_id', m.doc_id, 'title', d.title, 'ord', m.ord, 'content', m.content, 'context', m.context,
      'score', f.score, 'cosine', f.cosine
    ) order by f.score desc, m.id)
    from (select * from fused order by score desc, id limit least(greatest(p_limit, 1), 30)) f
    join mine m on m.id = f.id
    join aro_kb_documents d on d.id = m.doc_id
  ), '[]'::jsonb);
end $$;

do $$
declare f text;
begin
  foreach f in array array['aro_kb_add(text, text, text, integer, jsonb)', 'aro_kb_search(text, text, jsonb, text, jsonb, integer)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
