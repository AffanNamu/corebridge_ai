-- ARO's parts library (docs/PARTS_LIBRARY.md): real electronic parts with their pins, packages and the address of the maker's
-- data sheet, for the chat, ARO Code, the Workspace, ARO Vision and Electronics Studio. The rows come from the KiCad symbol
-- library (CC BY-SA 4.0, THIRD_PARTY_NOTICES.md) through scripts/build_parts.py and are loaded apart from this file.
-- Nothing here belongs to a user. Only the server reads it.

create table if not exists public.aro_part_pins (
  id integer primary key,
  -- [[number, name, kind, [other uses]], ...]
  pins jsonb not null
);

create table if not exists public.aro_parts (
  id integer primary key,
  name text not null,
  -- The name in capitals without signs, and the same without the package and without the open places ("Tx") at its end.
  key text not null,
  stem text not null,
  lib text not null,
  about text not null default '',
  words text not null default '',
  sheet text not null default '',
  package text not null default '',
  pins_id integer not null references public.aro_part_pins (id),
  pin_count integer not null,
  search tsvector generated always as (
    setweight(to_tsvector('simple', name), 'A') || setweight(to_tsvector('simple', about), 'B') || setweight(to_tsvector('simple', words || ' ' || translate(lib, '_', ' ') || ' ' || package), 'C')
  ) stored
);
create index if not exists aro_parts_key on public.aro_parts (key text_pattern_ops);
create index if not exists aro_parts_stem on public.aro_parts (stem);
create index if not exists aro_parts_search on public.aro_parts using gin (search);

alter table public.aro_part_pins enable row level security;
alter table public.aro_parts enable row level security;
revoke all on public.aro_part_pins, public.aro_parts from anon, authenticated;
grant select, insert, update, delete on public.aro_part_pins, public.aro_parts to service_role;

create or replace function public.aro_part_json(p public.aro_parts, p_pins boolean) returns jsonb
language sql stable set search_path = public as $$
  select jsonb_build_object('id', p.id, 'name', p.name, 'lib', p.lib, 'about', p.about, 'sheet', p.sheet, 'package', p.package, 'pin_count', p.pin_count)
    || case when p_pins then jsonb_build_object('pins', (select x.pins from aro_part_pins x where x.id = p.pins_id)) else '{}'::jsonb end
$$;

-- The parts behind names as people write them. For each name: "exact" (this very name), "order" (the library's part, asked for
-- with an ordering code: LM358N, STM32F103C8T6), "family" (parts that begin like this),
-- "mention" (parts that name it in their description) or "none".
create or replace function public.aro_parts_find(p_keys text[], p_limit integer default 6) returns jsonb
language plpgsql stable set search_path = public as $$
declare
  k text;
  base text;
  how text;
  ids integer[];
  total integer;
  best integer;
  out jsonb := '[]'::jsonb;
begin
  foreach k in array p_keys[1:12] loop
    continue when k !~ '^[A-Z0-9]{4,40}$';
    how := 'exact';
    select array_agg(id order by id) into ids from aro_parts where key = k;
    if ids is null then
      -- All packages of the part; "LM317" is not "LM317L", and "LM35" is not "LM358".
      select array_agg(id order by name) into ids from aro_parts where stem = k;
    end if;
    if ids is null then
      how := 'order';
      select max(length(stem)) into best from aro_parts
        where stem = any (select left(k, n) from generate_series(4, length(k) - 1) n)
          and not (right(stem, 1) ~ '[0-9]' and substr(k, length(stem) + 1, 1) ~ '[0-9]')
          and length(k) - length(stem) <= 8;
      if best is not null then
        select array_agg(id order by name) into ids from aro_parts where stem = left(k, best);
      end if;
    end if;
    if ids is null then
      how := 'family';
      foreach base in array array[k, substring(k from '^[A-Z]*[0-9]+[A-Z]*[0-9]{2,}'), substring(k from '^[A-Z]*[0-9]+')] loop
        continue when base is null or length(base) < 4;
        select array_agg(id order by length(key), name) into ids from aro_parts
          where key like base || '%' and not (right(base, 1) ~ '[0-9]' and substr(key, length(base) + 1, 1) ~ '[0-9]');
        exit when ids is not null;
      end loop;
    end if;
    if ids is null then
      -- Boards and parts that say so themselves: "Pololu_Breakout_A4988".
      how := 'mention';
      select array_agg(id order by ts_rank(search, to_tsquery('simple', lower(k))) desc, name) into ids from aro_parts where search @@ to_tsquery('simple', lower(k));
    end if;
    total := coalesce(array_length(ids, 1), 0);
    out := out || jsonb_build_object('key', k, 'match', case when total = 0 then 'none' else how end, 'total', total,
      'parts', coalesce((select jsonb_agg(aro_part_json(p, true) order by i.n) from unnest(ids[1:least(greatest(p_limit, 1), 12)]) with ordinality i(id, n) join aro_parts p on p.id = i.id), '[]'::jsonb));
  end loop;
  return out;
end $$;

-- Parts by what they do ("3.3V low dropout regulator SOT-223"). Each term is a word or words that may stand for each other,
-- "low dropout|ldo". The parts with all terms, and when nothing has them all, those with the most of them.
create or replace function public.aro_parts_search(p_terms text[], p_lib text default null, p_limit integer default 20, p_offset integer default 0) returns jsonb
language plpgsql stable set search_path = public as $$
declare
  t text;
  w text;
  one tsquery;
  terms tsquery[] := '{}';
  any_of tsquery;
  most integer;
  rows jsonb;
begin
  foreach t in array p_terms[1:12] loop
    one := null;
    foreach w in array string_to_array(t, '|') loop
      continue when numnode(phraseto_tsquery('simple', w)) = 0;
      one := case when one is null then phraseto_tsquery('simple', w) else one || phraseto_tsquery('simple', w) end;
      if w ~ '^[A-Za-z0-9]{3,}$' then one := one || to_tsquery('simple', lower(w) || ':*'); end if;
    end loop;
    continue when one is null;
    terms := terms || one;
    any_of := case when any_of is null then one else any_of || one end;
  end loop;
  if any_of is null and p_lib is null then return jsonb_build_object('whole', false, 'parts', '[]'::jsonb); end if;
  with hits as (
    select p.id, (select count(*) from unnest(terms) q where p.search @@ q) as n, case when any_of is null then 0 else ts_rank(p.search, any_of, 1) end as rank, p.name
    from aro_parts p where (any_of is null or p.search @@ any_of) and (p_lib is null or p.lib = p_lib)
  ), shown as (
    select h.*, row_number() over (order by h.n desc, h.rank desc, h.name) as place from hits h
    where h.n = cardinality(terms) or not exists (select 1 from hits x where x.n = cardinality(terms))
  )
  select max(s.n), jsonb_agg(aro_part_json(p, false) order by s.place) into most, rows from shown s join aro_parts p on p.id = s.id
    where s.place > greatest(p_offset, 0) and s.place <= greatest(p_offset, 0) + least(greatest(p_limit, 1), 50);
  return jsonb_build_object('whole', coalesce(most, 0) = cardinality(terms) and rows is not null, 'parts', coalesce(rows, '[]'::jsonb));
end $$;

create or replace function public.aro_part_get(p_id integer) returns jsonb
language sql stable set search_path = public as $$ select aro_part_json(p, true) from aro_parts p where p.id = p_id $$;

revoke all on function public.aro_part_json(public.aro_parts, boolean), public.aro_parts_find(text[], integer), public.aro_parts_search(text[], text, integer, integer),
  public.aro_part_get(integer) from public, anon, authenticated;
grant execute on function public.aro_part_json(public.aro_parts, boolean), public.aro_parts_find(text[], integer), public.aro_parts_search(text[], text, integer, integer),
  public.aro_part_get(integer) to service_role;
