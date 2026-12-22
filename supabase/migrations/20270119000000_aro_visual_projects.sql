-- ARO Visual Intelligence (docs/VISUAL_INTELLIGENCE.md): what ARO remembers about something the user is working on with
-- photos, such as a circuit board, a machine or an experiment.
--
--   * A visual project belongs to an ARO project (aro_projects), and its photos are ordinary Library files (aro_assets):
--     there is no second project or file system.
--   * Records are the memory: specifications, observations, measurements, possible causes, tests, findings, questions.
--     Each says how ARO knows it (basis). The rules that keep guesses apart from facts are checked here, so no code path
--     can store a guess as a measurement or as a confirmed finding.
--   * New evidence replaces old records; it never overwrites them ("superseded", with a link to the old one).
--
-- Same security model as the other ARO tables: RLS on, no policies, functions for the service role only.

create table if not exists public.aro_visual_projects (
  id            uuid primary key default gen_random_uuid(),
  user_id       text not null check (user_id ~ '^[A-Za-z0-9_-]{1,128}$'),
  project_id    uuid not null unique references public.aro_projects (id) on delete cascade,
  -- Made together with its ARO project, so deleting one deletes the other.
  own_project   boolean not null default true,
  category      text not null default 'general' check (category in
                  ('electronics', 'electrical', 'mechanical', 'laboratory', 'education', 'research', 'industrial', 'medical_equipment', 'general')),
  equipment     text not null default '' check (length(equipment) <= 300),
  problem       text not null default '' check (length(problem) <= 1000),
  hazard        text not null default 'unknown' check (hazard in ('unknown', 'low', 'mains', 'high_energy', 'other')),
  status        text not null default 'active' check (status in ('active', 'solved', 'archived')),
  -- Where the work stands: { task, last_done, next, waiting_for, cause }.
  state         jsonb not null default '{}'::jsonb check (jsonb_typeof(state) = 'object' and length(state::text) <= 8000),
  summary       text not null default '' check (length(summary) <= 6000),
  -- The last number used per kind of record, so a deleted number is never given to something else.
  counters      jsonb not null default '{}'::jsonb,
  created_at    timestamptz not null default now(),
  last_activity timestamptz not null default now()
);
create index if not exists aro_visual_projects_user on public.aro_visual_projects (user_id, last_activity desc);

create table if not exists public.aro_visual_images (
  id         uuid primary key default gen_random_uuid(),
  visual_id  uuid not null references public.aro_visual_projects (id) on delete cascade,
  user_id    text not null,
  -- Deleting the photo from the Library removes it here too.
  asset_id   uuid not null references public.aro_assets (id) on delete cascade,
  n          integer not null,
  image_hash text not null check (image_hash ~ '^[0-9a-f]{64}$'),
  -- Upright size: marks are in thousandths of this picture.
  width      integer not null check (width between 0 and 50000),
  height     integer not null check (height between 0 and 50000),
  taken      text not null default 'upload' check (taken in ('camera', 'live', 'upload')),
  caption    text not null default '' check (length(caption) <= 1000),
  report     jsonb check (report is null or length(report::text) <= 60000),
  created_at timestamptz not null default now(),
  unique (visual_id, n),
  unique (visual_id, image_hash)
);
create index if not exists aro_visual_images_asset on public.aro_visual_images (asset_id);
create index if not exists aro_visual_images_user on public.aro_visual_images (user_id);

create table if not exists public.aro_visual_records (
  id         uuid primary key default gen_random_uuid(),
  visual_id  uuid not null references public.aro_visual_projects (id) on delete cascade,
  user_id    text not null,
  kind       text not null check (kind in ('spec', 'observation', 'measurement', 'hypothesis', 'test', 'finding', 'question', 'decision')),
  n          integer not null,
  text       text not null check (length(text) between 1 and 2000),
  -- How ARO knows: the user said it; read from an instrument in a photo; from a document the user gave or named; seen in
  -- a photo; worked out by a model.
  basis      text not null check (basis in ('user', 'instrument_photo', 'document', 'picture', 'model')),
  status     text not null,
  -- spec, measurement: { name?, value, unit, tolerance?, min?, max?, place?, instrument?, verdict?, expected? }
  -- test: { how?, name?, unit?, min?, max?, expected?, place?, safety?[], result? }
  body       jsonb not null default '{}'::jsonb check (jsonb_typeof(body) = 'object' and length(body::text) <= 8000),
  -- Refs of the records it rests on ('M1', 'T2').
  evidence   text[] not null default '{}' check (cardinality(evidence) <= 20),
  image_id   uuid references public.aro_visual_images (id) on delete set null,
  replaces   uuid references public.aro_visual_records (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (visual_id, kind, n),
  constraint aro_visual_status check (case kind
    when 'hypothesis' then status in ('possible', 'likely', 'unlikely', 'rejected', 'superseded')
    when 'test' then status in ('next', 'passed', 'failed', 'unclear', 'skipped', 'superseded')
    when 'finding' then status in ('confirmed', 'uncertain', 'superseded')
    when 'question' then status in ('open', 'answered', 'superseded')
    else status in ('current', 'superseded') end),
  -- A measurement comes from the user or from an instrument, never from a model looking at a photo.
  constraint aro_visual_measured check (kind <> 'measurement'
    or (basis in ('user', 'instrument_photo') and jsonb_typeof(body->'value') = 'number' and length(coalesce(body->>'unit', '')) between 1 and 20)),
  -- A finding is confirmed by the user or by evidence.
  constraint aro_visual_confirmed check (kind <> 'finding' or status <> 'confirmed' or basis = 'user' or cardinality(evidence) > 0)
);
create index if not exists aro_visual_records_project on public.aro_visual_records (visual_id, kind, n);
create index if not exists aro_visual_records_user on public.aro_visual_records (user_id);

create table if not exists public.aro_visual_annotations (
  id          uuid primary key default gen_random_uuid(),
  image_id    uuid not null references public.aro_visual_images (id) on delete cascade,
  user_id     text not null,
  n           integer not null,
  kind        text not null check (kind in ('box', 'arrow', 'point', 'highlight')),
  label       text not null check (length(label) between 1 and 120),
  -- left, top, right, bottom in thousandths of the upright picture.
  box         integer[] not null check (cardinality(box) = 4 and box[1] >= 0 and box[2] >= 0 and box[3] <= 1000 and box[4] <= 1000
                                        and box[3] > box[1] and box[4] > box[2]),
  confidence  text not null check (confidence in ('sure', 'likely', 'guess')),
  explanation text not null default '' check (length(explanation) <= 600),
  record_id   uuid references public.aro_visual_records (id) on delete set null,
  source      text not null default 'aro' check (source in ('aro', 'user')),
  status      text not null default 'unverified' check (status in ('unverified', 'confirmed', 'rejected')),
  created_at  timestamptz not null default now(),
  unique (image_id, n)
);
create index if not exists aro_visual_annotations_user on public.aro_visual_annotations (user_id);

-- What was said, for showing the conversation again. The memory is the records, not this.
create table if not exists public.aro_visual_turns (
  id         bigint generated always as identity primary key,
  visual_id  uuid not null references public.aro_visual_projects (id) on delete cascade,
  user_id    text not null,
  turn_id    uuid not null,
  role       text not null check (role in ('user', 'aro')),
  text       text not null default '' check (length(text) <= 20000),
  image_ids  uuid[] not null default '{}',
  -- ARO's turns: { refs, state, notes }: the checkpoint after this turn.
  data       jsonb not null default '{}'::jsonb check (length(data::text) <= 20000),
  created_at timestamptz not null default now(),
  unique (visual_id, turn_id, role)
);
create index if not exists aro_visual_turns_project on public.aro_visual_turns (visual_id, id desc);
create index if not exists aro_visual_turns_user on public.aro_visual_turns (user_id);

do $$
declare t text;
begin
  foreach t in array array['aro_visual_projects', 'aro_visual_images', 'aro_visual_records', 'aro_visual_annotations', 'aro_visual_turns'] loop
    execute format('alter table public.%I enable row level security', t);
    execute format('revoke all on table public.%I from anon, authenticated', t);
    execute format('grant all on table public.%I to service_role', t);
  end loop;
end $$;

-- ----------------------------------------------------------------------------------------------------------------- reading

-- H for a possible cause and A for something asked: C and Q would read like a capacitor or a transistor on the board.
create or replace function public.aro_visual_letter(p_kind text)
returns text language sql immutable as $$
  select case p_kind when 'spec' then 'S' when 'observation' then 'O' when 'measurement' then 'M' when 'hypothesis' then 'H'
                     when 'test' then 'T' when 'finding' then 'F' when 'question' then 'A' else 'D' end
$$;

create or replace function public.aro_visual_json(v aro_visual_projects)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', v.id, 'project_id', v.project_id, 'name', p.name, 'category', v.category, 'equipment', v.equipment, 'problem', v.problem,
    'hazard', v.hazard, 'status', v.status, 'state', v.state, 'summary', v.summary, 'created_at', v.created_at, 'last_activity', v.last_activity,
    'photos', (select count(*) from aro_visual_images i where i.visual_id = v.id),
    'measurements', (select count(*) from aro_visual_records r where r.visual_id = v.id and r.kind = 'measurement'),
    'cover', (select i.asset_id from aro_visual_images i where i.visual_id = v.id order by i.n desc limit 1))
  from aro_projects p where p.id = v.project_id
$$;

create or replace function public.aro_visual_record_json(r aro_visual_records)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', r.id, 'ref', aro_visual_letter(r.kind) || r.n, 'kind', r.kind, 'text', r.text, 'basis', r.basis, 'status', r.status, 'body', r.body,
    'evidence', to_jsonb(r.evidence), 'image_id', r.image_id, 'created_at', r.created_at, 'updated_at', r.updated_at,
    'replaces', (select aro_visual_letter(o.kind) || o.n from aro_visual_records o where o.id = r.replaces))
$$;

create or replace function public.aro_visual_list(p_user text, p_archived boolean default false)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(aro_visual_json(v) order by v.last_activity desc), '[]'::jsonb)
    from (select * from aro_visual_projects where user_id = p_user and (status = 'archived') = coalesce(p_archived, false)
           order by last_activity desc limit 200) v
$$;

-- Everything ARO remembers about one project, with the newest p_turns messages.
create or replace function public.aro_visual_get(p_user text, p_id uuid, p_turns integer default 60)
returns jsonb language sql stable set search_path = public as $$
  select aro_visual_json(v) || jsonb_build_object(
    'images', (select coalesce(jsonb_agg(jsonb_build_object('id', i.id, 'n', i.n, 'asset_id', i.asset_id, 'hash', i.image_hash, 'width', i.width,
                 'height', i.height, 'taken', i.taken, 'caption', i.caption, 'report', i.report, 'created_at', i.created_at) order by i.n), '[]'::jsonb)
                 from aro_visual_images i where i.visual_id = v.id),
    'annotations', (select coalesce(jsonb_agg(jsonb_build_object('id', a.id, 'image_id', a.image_id, 'n', a.n, 'kind', a.kind, 'label', a.label,
                 'box', to_jsonb(a.box), 'confidence', a.confidence, 'explanation', a.explanation, 'source', a.source, 'status', a.status,
                 'record', (select aro_visual_letter(r.kind) || r.n from aro_visual_records r where r.id = a.record_id)) order by i.n, a.n), '[]'::jsonb)
                 from aro_visual_annotations a join aro_visual_images i on i.id = a.image_id where i.visual_id = v.id),
    'records', (select coalesce(jsonb_agg(aro_visual_record_json(r) order by r.created_at, r.kind, r.n), '[]'::jsonb)
                 from aro_visual_records r where r.visual_id = v.id),
    'turns', (select coalesce(jsonb_agg(jsonb_build_object('role', t.role, 'text', t.text, 'image_ids', to_jsonb(t.image_ids), 'data', t.data,
                 'created_at', t.created_at) order by t.id), '[]'::jsonb)
                 from (select * from aro_visual_turns where visual_id = v.id order by id desc limit least(greatest(coalesce(p_turns, 60), 0), 400)) t))
    from aro_visual_projects v where v.id = p_id and v.user_id = p_user
$$;

-- ----------------------------------------------------------------------------------------------------------------- changing

-- Creates (p_id null) or changes a visual project. p: { name?, project_id?, category?, equipment?, problem?, status? }.
create or replace function public.aro_visual_save(p_user text, p_id uuid, p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  v aro_visual_projects;
  v_project uuid := nullif(p->>'project_id', '')::uuid;
  v_name text := left(btrim(coalesce(p->>'name', '')), 120);
  v_made jsonb;
begin
  if p_id is not null then
    select * into v from aro_visual_projects where id = p_id and user_id = p_user for update;
    if not found then return jsonb_build_object('error', 'This visual project was not found.'); end if;
  else
    if (select count(*) from aro_visual_projects where user_id = p_user) >= 200 then
      return jsonb_build_object('error', 'You have reached 200 visual projects. Delete some first.');
    end if;
    if v_project is not null then
      if not exists (select 1 from aro_projects where id = v_project and user_id = p_user) then
        return jsonb_build_object('error', 'Project not found.');
      end if;
      select * into v from aro_visual_projects where project_id = v_project;
      if found then return jsonb_build_object('visual', aro_visual_json(v), 'existing', true); end if;
    else
      v_made := aro_project_save(p_user, null, case when v_name = '' then 'Visual project' else v_name end, '');
      if v_made ? 'error' then return v_made; end if;
      v_project := (v_made->'project'->>'id')::uuid;
    end if;
    insert into aro_visual_projects (user_id, project_id, own_project) values (p_user, v_project, v_made is not null) returning * into v;
  end if;
  begin
    update aro_visual_projects set
      category = coalesce(nullif(p->>'category', ''), category),
      equipment = left(coalesce(p->>'equipment', equipment), 300),
      problem = left(coalesce(p->>'problem', problem), 1000),
      status = coalesce(nullif(p->>'status', ''), status)
     where id = v.id returning * into v;
  exception when check_violation then
    return jsonb_build_object('error', 'Unknown category or status.');
  end;
  if p_id is not null and v_name <> '' then update aro_projects set name = v_name, updated_at = now() where id = v.project_id; end if;
  return jsonb_build_object('visual', aro_visual_json(v));
end $$;

-- Puts a photo (already a Library file) into a project. The same picture twice is the same photo.
create or replace function public.aro_visual_image_add(p_user text, p_id uuid, p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  v aro_visual_projects;
  i aro_visual_images;
  v_n integer;
begin
  select * into v from aro_visual_projects where id = p_id and user_id = p_user for update;
  if not found then return jsonb_build_object('error', 'This visual project was not found.'); end if;
  select * into i from aro_visual_images where visual_id = v.id and image_hash = p->>'hash';
  if found then
    if p ? 'report' and jsonb_typeof(p->'report') = 'object' then update aro_visual_images set report = p->'report' where id = i.id; end if;
    return jsonb_build_object('id', i.id, 'n', i.n, 'existing', true);
  end if;
  if (select count(*) from aro_visual_images where visual_id = v.id) >= 300 then
    return jsonb_build_object('error', 'This project has 300 photos. Delete some first.');
  end if;
  if not exists (select 1 from aro_assets where id = (p->>'asset_id')::uuid and user_id = p_user) then
    return jsonb_build_object('error', 'The photo was not found in your Library.');
  end if;
  v_n := coalesce((v.counters->>'image')::integer, 0) + 1;
  insert into aro_visual_images (visual_id, user_id, asset_id, n, image_hash, width, height, taken, caption, report)
  values (v.id, p_user, (p->>'asset_id')::uuid, v_n, p->>'hash', coalesce((p->>'width')::integer, 0), coalesce((p->>'height')::integer, 0),
          coalesce(nullif(p->>'taken', ''), 'upload'), left(coalesce(p->>'caption', ''), 1000),
          case when jsonb_typeof(p->'report') = 'object' then p->'report' end)
  returning * into i;
  update aro_visual_projects set counters = counters || jsonb_build_object('image', v_n), last_activity = now() where id = v.id;
  return jsonb_build_object('id', i.id, 'n', i.n);
end $$;

create or replace function public.aro_visual_ref(p_visual uuid, p_ref text)
returns uuid language sql stable set search_path = public as $$
  select id from aro_visual_records where visual_id = p_visual and aro_visual_letter(kind) || n = upper(btrim(p_ref))
$$;

-- One finished turn, all or nothing:
--   { turn_id, user: { text, image_ids }, aro: { text, data }, project: { category?, equipment?, problem?, hazard?, status?, name? },
--     records: [{ kind, text, basis, status, body?, evidence?, image_id?, replaces? (ref) }],
--     updates: [{ ref, status, body?, evidence? }],
--     annotations: [{ image_id, kind, label, box, confidence, explanation?, record? (index in records, or a ref) }], state, summary }
-- Sending the same turn_id again changes nothing.
create or replace function public.aro_visual_apply(p_user text, p_id uuid, p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  v aro_visual_projects;
  r jsonb;
  row_ aro_visual_records;
  v_n integer;
  v_count jsonb;
  v_old uuid;
  v_ids uuid[] := '{}';
  v_refs text[] := '{}';
  v_rec uuid;
  v_ev text[];
  v_images uuid[];
begin
  select * into v from aro_visual_projects where id = p_id and user_id = p_user for update;
  if not found then return jsonb_build_object('error', 'This visual project was not found.'); end if;
  if exists (select 1 from aro_visual_turns where visual_id = v.id and turn_id = (p->>'turn_id')::uuid) then
    return jsonb_build_object('duplicate', true, 'refs', '[]'::jsonb);
  end if;
  if (select count(*) from aro_visual_records where visual_id = v.id) >= 3000 then
    return jsonb_build_object('error', 'This project''s memory is full (3,000 records). Delete what you no longer need, or start a new project.');
  end if;
  v_count := v.counters;

  for r in select * from jsonb_array_elements(coalesce(p->'records', '[]'::jsonb)) loop
    v_n := coalesce((v_count->>(r->>'kind'))::integer, 0) + 1;
    v_old := case when nullif(r->>'replaces', '') is not null then aro_visual_ref(v.id, r->>'replaces') end;
    -- Evidence has to exist. "R0" means the first record of this turn.
    select coalesce(array_agg(distinct e.ref), '{}') into v_ev from (
      select case when x ~ '^R[0-9]+$' then v_refs[substr(x, 2)::integer + 1] else upper(x) end as ref
        from jsonb_array_elements_text(coalesce(r->'evidence', '[]'::jsonb)) x) e
      where e.ref is not null and aro_visual_ref(v.id, e.ref) is not null;
    insert into aro_visual_records (visual_id, user_id, kind, n, text, basis, status, body, evidence, image_id, replaces)
    values (v.id, p_user, r->>'kind', v_n, left(r->>'text', 2000), r->>'basis',
            -- Without evidence that exists, a finding ARO worked out stays uncertain.
            case when r->>'kind' = 'finding' and r->>'status' = 'confirmed' and r->>'basis' <> 'user' and cardinality(v_ev) = 0 then 'uncertain' else r->>'status' end,
            coalesce(r->'body', '{}'::jsonb), v_ev,
            (select i.id from aro_visual_images i where i.visual_id = v.id and i.id = nullif(r->>'image_id', '')::uuid), v_old)
    returning * into row_;
    if v_old is not null then update aro_visual_records set status = 'superseded', updated_at = now() where id = v_old; end if;
    v_count := v_count || jsonb_build_object(r->>'kind', v_n);
    v_ids := v_ids || row_.id;
    v_refs := v_refs || (aro_visual_letter(row_.kind) || row_.n);
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p->'updates', '[]'::jsonb)) loop
    v_rec := aro_visual_ref(v.id, r->>'ref');
    continue when v_rec is null;
    select coalesce(array_agg(distinct e.ref), '{}') into v_ev from (
      select case when x ~ '^R[0-9]+$' then v_refs[substr(x, 2)::integer + 1] else upper(x) end as ref
        from jsonb_array_elements_text(coalesce(r->'evidence', '[]'::jsonb)) x) e
      where e.ref is not null and aro_visual_ref(v.id, e.ref) is not null;
    update aro_visual_records set status = coalesce(nullif(r->>'status', ''), status), body = body || coalesce(r->'body', '{}'::jsonb),
           evidence = (select coalesce(array_agg(distinct x), '{}') from unnest(evidence || v_ev) x), updated_at = now()
     where id = v_rec and visual_id = v.id;
  end loop;

  for r in select * from jsonb_array_elements(coalesce(p->'annotations', '[]'::jsonb)) loop
    continue when not exists (select 1 from aro_visual_images i where i.visual_id = v.id and i.id = (r->>'image_id')::uuid);
    select coalesce(max(n), 0) + 1 into v_n from aro_visual_annotations where image_id = (r->>'image_id')::uuid;
    continue when v_n > 60;
    insert into aro_visual_annotations (image_id, user_id, n, kind, label, box, confidence, explanation, record_id, source)
    values ((r->>'image_id')::uuid, p_user, v_n, r->>'kind', left(r->>'label', 120),
            (select array_agg(x::integer order by o) from jsonb_array_elements_text(r->'box') with ordinality b(x, o)),
            r->>'confidence', left(coalesce(r->>'explanation', ''), 600),
            case when jsonb_typeof(r->'record') = 'number' then v_ids[(r->>'record')::integer + 1]
                 when nullif(r->>'record', '') is not null then aro_visual_ref(v.id, r->>'record') end,
            coalesce(nullif(r->>'source', ''), 'aro'));
  end loop;

  select coalesce(array_agg(i.id), '{}') into v_images from aro_visual_images i
   where i.visual_id = v.id and i.id::text in (select jsonb_array_elements_text(coalesce(p->'user'->'image_ids', '[]'::jsonb)));
  if p ? 'user' then
    insert into aro_visual_turns (visual_id, user_id, turn_id, role, text, image_ids)
    values (v.id, p_user, (p->>'turn_id')::uuid, 'user', left(coalesce(p->'user'->>'text', ''), 20000), v_images);
  end if;
  if p ? 'aro' then
    insert into aro_visual_turns (visual_id, user_id, turn_id, role, text, data)
    values (v.id, p_user, (p->>'turn_id')::uuid, 'aro', left(coalesce(p->'aro'->>'text', ''), 20000),
            coalesce(p->'aro'->'data', '{}'::jsonb) || jsonb_build_object('refs', to_jsonb(v_refs)));
  end if;
  delete from aro_visual_turns where visual_id = v.id and id <= (
    select id from aro_visual_turns where visual_id = v.id order by id desc offset 400 limit 1);

  update aro_visual_projects set
    category = coalesce(nullif(p->'project'->>'category', ''), category),
    equipment = left(coalesce(nullif(p->'project'->>'equipment', ''), equipment), 300),
    problem = left(coalesce(nullif(p->'project'->>'problem', ''), problem), 1000),
    hazard = coalesce(nullif(p->'project'->>'hazard', ''), hazard),
    status = coalesce(nullif(p->'project'->>'status', ''), status),
    state = coalesce(p->'state', state), summary = left(coalesce(p->>'summary', summary), 6000),
    counters = v_count, last_activity = now()
   where id = v.id;
  update aro_projects set updated_at = now(), name = coalesce(nullif(left(btrim(p->'project'->>'name'), 120), ''), name) where id = v.project_id;
  return jsonb_build_object('refs', to_jsonb(v_refs));
end $$;

-- The user corrects a record: the old one is kept as superseded, and the new one rests on the user's word.
create or replace function public.aro_visual_record_correct(p_user text, p_record uuid, p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  o aro_visual_records;
  v aro_visual_projects;
  n_ aro_visual_records;
  v_n integer;
begin
  select * into o from aro_visual_records where id = p_record and user_id = p_user;
  if not found then return jsonb_build_object('error', 'This was not found in the project''s memory.'); end if;
  select * into v from aro_visual_projects where id = o.visual_id for update;
  v_n := coalesce((v.counters->>o.kind)::integer, 0) + 1;
  begin
    insert into aro_visual_records (visual_id, user_id, kind, n, text, basis, status, body, evidence, image_id, replaces)
    values (v.id, p_user, o.kind, v_n, left(coalesce(nullif(btrim(p->>'text'), ''), o.text), 2000), 'user',
            coalesce(nullif(p->>'status', ''), case when o.status = 'superseded' then 'current' when o.kind = 'finding' then 'confirmed' else o.status end),
            o.body || coalesce(p->'body', '{}'::jsonb), o.evidence, o.image_id, o.id)
    returning * into n_;
  exception when check_violation then
    return jsonb_build_object('error', 'That can''t be saved for this kind of record.');
  end;
  update aro_visual_records set status = 'superseded', updated_at = now() where id = o.id;
  -- Marks on photos follow the corrected record.
  update aro_visual_annotations set record_id = n_.id where record_id = o.id;
  update aro_visual_projects set counters = counters || jsonb_build_object(o.kind, v_n), last_activity = now() where id = v.id;
  return jsonb_build_object('record', aro_visual_record_json(n_), 'visual_id', v.id);
end $$;

create or replace function public.aro_visual_record_delete(p_user text, p_record uuid)
returns uuid language sql set search_path = public as $$
  delete from aro_visual_records where id = p_record and user_id = p_user returning visual_id
$$;

create or replace function public.aro_visual_state_set(p_user text, p_id uuid, p_state jsonb, p_summary text)
returns void language sql set search_path = public as $$
  update aro_visual_projects set state = p_state, summary = left(p_summary, 6000) where id = p_id and user_id = p_user
$$;

-- The user confirms, rejects, renames or moves a mark (p_id), or adds one (p_id null, p.image_id).
create or replace function public.aro_visual_annotation_save(p_user text, p_id uuid, p jsonb)
returns jsonb language plpgsql set search_path = public as $$
declare
  a aro_visual_annotations;
  v_box integer[] := (select array_agg(x::integer order by o) from jsonb_array_elements_text(coalesce(p->'box', 'null'::jsonb)) with ordinality b(x, o) where jsonb_typeof(p->'box') = 'array');
begin
  if p_id is null then
    if not exists (select 1 from aro_visual_images where id = (p->>'image_id')::uuid and user_id = p_user) then
      return jsonb_build_object('error', 'Photo not found.');
    end if;
    insert into aro_visual_annotations (image_id, user_id, n, kind, label, box, confidence, explanation, source, status)
    select (p->>'image_id')::uuid, p_user, coalesce(max(n), 0) + 1, coalesce(p->>'kind', 'box'), left(btrim(p->>'label'), 120), v_box, 'sure',
           left(coalesce(p->>'explanation', ''), 600), 'user', 'confirmed' from aro_visual_annotations where image_id = (p->>'image_id')::uuid
    returning * into a;
  else
    update aro_visual_annotations set status = coalesce(nullif(p->>'status', ''), status), label = left(coalesce(nullif(btrim(p->>'label'), ''), label), 120),
           box = coalesce(v_box, box), explanation = left(coalesce(p->>'explanation', explanation), 600)
     where id = p_id and user_id = p_user returning * into a;
    if not found then return jsonb_build_object('error', 'Mark not found.'); end if;
  end if;
  return jsonb_build_object('id', a.id, 'n', a.n, 'status', a.status);
exception when check_violation or not_null_violation then
  return jsonb_build_object('error', 'That mark can''t be saved: check its name and place.');
end $$;

create or replace function public.aro_visual_annotation_delete(p_user text, p_id uuid)
returns boolean language plpgsql set search_path = public as $$
begin
  delete from aro_visual_annotations where id = p_id and user_id = p_user;
  return found;
end $$;

-- Removes a photo with its marks and every saved report on it. Returns its Library file for the caller to delete.
create or replace function public.aro_visual_image_delete(p_user text, p_image uuid)
returns jsonb language plpgsql set search_path = public as $$
declare i aro_visual_images;
begin
  delete from aro_visual_images where id = p_image and user_id = p_user returning * into i;
  if not found then return jsonb_build_object('error', 'Photo not found.'); end if;
  -- Also comparisons with it and closer looks at its parts: they are saved under the project's id.
  delete from aro_vision_analyses where user_id = p_user and (image_hash = i.image_hash or conversation_id = i.visual_id::text);
  return jsonb_build_object('asset_id', i.asset_id, 'visual_id', i.visual_id);
end $$;

-- Deletes a project's memory. Returns its photos' Library files, for the caller to delete when the user asked for that.
create or replace function public.aro_visual_delete(p_user text, p_id uuid)
returns jsonb language plpgsql set search_path = public as $$
declare
  v aro_visual_projects;
  v_assets jsonb;
begin
  select * into v from aro_visual_projects where id = p_id and user_id = p_user for update;
  if not found then return jsonb_build_object('error', 'This visual project was not found.'); end if;
  select coalesce(jsonb_agg(asset_id), '[]'::jsonb) into v_assets from aro_visual_images where visual_id = v.id;
  delete from aro_vision_analyses a using aro_visual_images i where i.visual_id = v.id and a.user_id = p_user and a.image_hash = i.image_hash;
  delete from aro_vision_analyses where user_id = p_user and conversation_id = v.id::text;
  delete from aro_visual_projects where id = v.id;
  if v.own_project then delete from aro_projects where id = v.project_id; end if;
  return jsonb_build_object('deleted', true, 'assets', v_assets);
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'aro_visual_letter(text)', 'aro_visual_json(aro_visual_projects)', 'aro_visual_record_json(aro_visual_records)', 'aro_visual_list(text, boolean)',
    'aro_visual_get(text, uuid, integer)', 'aro_visual_save(text, uuid, jsonb)', 'aro_visual_image_add(text, uuid, jsonb)', 'aro_visual_ref(uuid, text)',
    'aro_visual_apply(text, uuid, jsonb)', 'aro_visual_record_correct(text, uuid, jsonb)', 'aro_visual_record_delete(text, uuid)',
    'aro_visual_state_set(text, uuid, jsonb, text)', 'aro_visual_annotation_save(text, uuid, jsonb)', 'aro_visual_annotation_delete(text, uuid)',
    'aro_visual_image_delete(text, uuid)', 'aro_visual_delete(text, uuid)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;

-- Pictures of visual projects are counted with the others.
alter table public.aro_vision_events drop constraint if exists aro_vision_events_surface_check;
alter table public.aro_vision_events add constraint aro_vision_events_surface_check check (surface in ('chat', 'code', 'studio', 'visual'));

-- Deleting an account deletes its visual projects too.
create or replace function public.aro_account_tables()
returns text[] language sql immutable as $$
  select array[
    'aro_visual_turns', 'aro_visual_annotations', 'aro_visual_records', 'aro_visual_images', 'aro_visual_projects',
    'aro_vision_analyses', 'aro_vision_events',
    'aro_applications', 'aro_profile',
    'aro_browser_control',
    'aro_browser_sites',
    'aro_resource_events',
    'aro_provider_keys',
    'aro_env_installs',
    'aro_connect_activity', 'aro_connect_holds',
    'aro_spend', 'aro_spend_limits',
    'aro_oauth_states', 'aro_connector_ops', 'aro_connectors',
    'aro_job_secrets', 'aro_connections', 'aro_job_requests', 'aro_audit_log', 'aro_job_plans', 'aro_jobs', 'aro_asset_links', 'aro_assets', 'aro_projects',
    'aro_memories', 'aro_memory_settings', 'aro_conversation_summaries', 'aro_kb_documents', 'aro_kb_chunks',
    'aro_agent_checkpoints', 'aro_agent_episodes', 'aro_agent_leases',
    'aro_api_keys', 'aro_token_counters', 'aro_rate_counters',
    'aro_usage_events', 'aro_usage_daily', 'aro_credit_ledger', 'aro_credit_balances',
    'aro_user_plans', 'aro_user_model_grants', 'aro_terms_acceptances', 'aro_contact_messages',
    'aro_bridge_calls', 'aro_bridge_pairings', 'aro_bridges', 'aro_free_access', 'aro_conversation_memory'
  ]
$$;
