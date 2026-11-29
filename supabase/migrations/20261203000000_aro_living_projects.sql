-- Living projects: results that build on each other, and update together.
--
--   * A job reads what it builds on ("sources"): the results of the jobs it
--     depends on, plus any assets named in input.from_assets. The song lyrics
--     feed the release copy, the script feeds the storyboard, and so on.
--   * A job's result records where it came from (asset links "derived_from",
--     at the exact versions used), and input.target_asset_id makes the result
--     a new version of an existing asset instead of a new one.
--   * Each asset knows what was made from it ("used_by"), and whether that was
--     made from an older version. aro_job_refresh_derived builds a plan that
--     re-makes everything downstream of an asset with its current version,
--     in order, each as a new version of the same item.

-- What a job builds on: its dependencies' results and input.from_assets (current versions; text clipped).
create or replace function public.aro_job_sources(j aro_jobs)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('asset_id', a.id, 'version', a.current_version, 'title', a.title, 'kind', a.kind,
           'text', left(v.inline_text, 20000)) order by s.ord), '[]'::jsonb)
    from (
      select x.asset_id as id, 0 as ord from aro_job_dependencies d join aro_jobs x on x.id = d.depends_on
       where d.job_id = j.id and x.asset_id is not null
      union
      select (e.value)::uuid, e.ordinality::integer
        from jsonb_array_elements_text(case when jsonb_typeof(j.input->'from_assets') = 'array' then j.input->'from_assets' else '[]'::jsonb end)
             with ordinality e
       where e.value ~ '^[0-9a-f-]{36}$'
    ) s
    join aro_assets a on a.id = s.id and a.user_id = j.user_id
    join aro_asset_versions v on v.asset_id = a.id and v.version = a.current_version
$$;

-- At most 6 sources reach a job.
create or replace function public.aro_job_sources_capped(j aro_jobs)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(s), '[]'::jsonb) from (
    select s from jsonb_array_elements(aro_job_sources(j)) s limit 6) t
$$;

create or replace function public.aro_job_claim(p_job uuid default null, p_lease_seconds integer default 150)
returns jsonb language plpgsql set search_path = public as $$
declare
  j aro_jobs;
  v_token uuid := gen_random_uuid();
begin
  loop
    select * into j from aro_jobs
     where (p_job is null or id = p_job)
       and (state = 'queued' or (state in ('planning', 'running', 'processing', 'reviewing') and (lease_until is null or lease_until < now())))
     order by seq limit 1
     for update skip locked;
    if j.id is null then return null; end if;
    if j.attempt >= j.max_attempts then
      perform aro_job_end(j.id, 'failed', coalesce(j.error_message, 'It stopped working several times in a row.'));
      if p_job is not null then return null; end if;
      continue;
    end if;
    exit;
  end loop;
  if j.state = 'queued' then perform aro_job_move(j.id, 'running', case when j.attempt > 0 then 'Trying again.' else 'Started.' end); end if;
  update aro_jobs set attempt = attempt + 1, lease_token = v_token,
         lease_until = now() + make_interval(secs => least(greatest(p_lease_seconds, 30), 900)),
         started_at = coalesce(started_at, now()), updated_at = now()
   where id = j.id returning * into j;
  return aro_job_json(j) || jsonb_build_object('user_id', j.user_id, 'input', j.input, 'step', j.step, 'step_state', j.step_state,
    'lease_token', j.lease_token, 'max_attempts', j.max_attempts, 'sources', aro_job_sources_capped(j));
end $$;

-- Finishes a job. Its result links to what it was made from; with input.target_asset_id
-- (an asset of the same user) the result is a new version of that asset.
create or replace function public.aro_job_complete(p_job uuid, p_token uuid, p_output jsonb, p_asset jsonb default null)
returns jsonb language plpgsql set search_path = public as $$
declare
  j aro_jobs;
  v_saved jsonb;
  v_asset uuid;
  v_target uuid;
  v_body jsonb;
begin
  select * into j from aro_jobs where id = p_job and lease_token = p_token for update;
  if j.id is null or aro_job_terminal(j.state) then return jsonb_build_object('error', 'The job is no longer running.'); end if;
  if p_asset is not null then
    if coalesce(j.input->>'target_asset_id', '') ~ '^[0-9a-f-]{36}$' then
      select id into v_target from aro_assets where id = (j.input->>'target_asset_id')::uuid and user_id = j.user_id;
    end if;
    v_body := p_asset || jsonb_build_object('source', 'job', 'source_ref', j.id::text,
      'links', (select coalesce(jsonb_agg(jsonb_build_object('to_asset', s->>'asset_id', 'to_version', (s->>'version')::integer, 'relation', 'derived_from')), '[]'::jsonb)
                  from jsonb_array_elements(aro_job_sources_capped(j)) s));
    if v_target is not null then v_body := v_body || jsonb_build_object('asset_id', v_target); end if;
    -- Only set the project when the job has one (a new version keeps the asset's project).
    if j.project_id is not null then v_body := v_body || jsonb_build_object('project_id', j.project_id); end if;
    v_saved := aro_asset_save(j.user_id, v_body);
    v_asset := nullif(v_saved->'asset'->>'id', '')::uuid;
  end if;
  if not aro_job_move(p_job, 'completed', 'Done.') then return jsonb_build_object('error', 'The job could not be completed from its state.'); end if;
  update aro_jobs set output = coalesce(p_output, '{}'::jsonb) || case when v_saved ? 'error' then jsonb_build_object('asset_error', v_saved->>'error') else '{}'::jsonb end,
         asset_id = v_asset, progress = 1, stage = 'Done', charged_credits = reserved_credits, reserved_credits = 0,
         lease_token = null, lease_until = null, step_state = '{}'::jsonb
   where id = p_job returning * into j;
  perform aro_job_release_dependents(p_job);
  return jsonb_build_object('job', aro_job_json(j));
end $$;

-- Assets whose current version was made from p_asset (directly), and whether from an older version of it.
create or replace function public.aro_asset_used_by(p_user text, p_asset uuid)
returns jsonb language sql stable set search_path = public as $$
  select coalesce(jsonb_agg(jsonb_build_object('id', f.id, 'title', f.title, 'kind', f.kind, 'source', f.source,
           'made_from_version', l.to_version, 'stale', l.to_version < t.current_version) order by f.updated_at desc), '[]'::jsonb)
    from aro_asset_links l
    join aro_assets f on f.id = l.from_asset and l.from_version = f.current_version and f.user_id = p_user
    join aro_assets t on t.id = l.to_asset and t.user_id = p_user
   where l.to_asset = p_asset
$$;

create or replace function public.aro_asset_get(p_user text, p_id uuid)
returns jsonb language sql stable set search_path = public as $$
  select aro_asset_json(a, true) || jsonb_build_object('used_by', aro_asset_used_by(p_user, a.id))
    from aro_assets a where a.id = p_id and a.user_id = p_user
$$;

-- Re-makes everything made from p_asset (and what was made from those, up to 5 jobs),
-- in order, each as a new version of the same item, using the current versions.
-- Only items ARO made in a job can be re-made. Starts at once (the user asked for it).
create or replace function public.aro_job_refresh_derived(p_user text, p_asset uuid)
returns jsonb language plpgsql set search_path = public as $$
declare
  root aro_assets;
  v_jobs jsonb := '[]'::jsonb;
  v_index jsonb := '{}'::jsonb;         -- asset id -> index of the job that re-makes it
  v_queue uuid[];
  v_parent uuid;
  c record;
  v_job aro_jobs;
  v_from jsonb;
  v_deps jsonb;
begin
  select * into root from aro_assets where id = p_asset and user_id = p_user;
  if root.id is null then return jsonb_build_object('error', 'Asset not found.'); end if;
  v_queue := array[root.id];
  while array_length(v_queue, 1) > 0 and jsonb_array_length(v_jobs) < 5 loop
    v_parent := v_queue[1];
    v_queue := v_queue[2:];
    for c in select f.* from aro_asset_links l join aro_assets f on f.id = l.from_asset and l.from_version = f.current_version
              where l.to_asset = v_parent and f.user_id = p_user and f.source = 'job' and f.source_ref ~ '^[0-9a-f-]{36}$'
              order by f.created_at loop
      exit when jsonb_array_length(v_jobs) >= 5;
      continue when v_index ? c.id::text or c.id = root.id;
      select * into v_job from aro_jobs where id = c.source_ref::uuid and user_id = p_user;
      continue when v_job.id is null;
      -- What this item was made from: items re-made in this plan come from their jobs (dependencies);
      -- the rest are read directly at their current versions.
      select coalesce(jsonb_agg(l2.to_asset) filter (where not v_index ? l2.to_asset::text), '[]'::jsonb),
             coalesce(jsonb_agg((v_index->>(l2.to_asset::text))::integer) filter (where v_index ? l2.to_asset::text), '[]'::jsonb)
        into v_from, v_deps
        from aro_asset_links l2 where l2.from_asset = c.id and l2.from_version = c.current_version;
      v_index := v_index || jsonb_build_object(c.id::text, jsonb_array_length(v_jobs));
      v_jobs := v_jobs || jsonb_build_array(jsonb_build_object(
        'engine', v_job.engine, 'title', left('Update: ' || c.title, 200),
        'input', (v_job.input - 'from_assets' - 'target_asset_id') || jsonb_build_object('from_assets', v_from, 'target_asset_id', c.id),
        'depends_on', v_deps));
      v_queue := v_queue || c.id;
    end loop;
  end loop;
  if jsonb_array_length(v_jobs) = 0 then
    return jsonb_build_object('error', 'Nothing ARO made from this item needs updating.');
  end if;
  return aro_job_plan_create(p_user, jsonb_build_object(
    'title', left('Update what was made from ' || root.title, 200),
    'summary', format('Re-makes %s item(s) with the current version of "%s". Each one gets a new version; the old ones stay in its history.', jsonb_array_length(v_jobs), root.title),
    'project_id', root.project_id, 'jobs', v_jobs), true);
end $$;

do $$
declare f text;
begin
  foreach f in array array[
    'aro_job_sources(aro_jobs)', 'aro_job_sources_capped(aro_jobs)', 'aro_job_claim(uuid, integer)',
    'aro_job_complete(uuid, uuid, jsonb, jsonb)', 'aro_asset_used_by(text, uuid)', 'aro_asset_get(text, uuid)',
    'aro_job_refresh_derived(text, uuid)'
  ] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
