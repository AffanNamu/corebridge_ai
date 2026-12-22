-- Design visualization (docs/DESIGN_VISUALIZATION.md): step-by-step explanations that are drawn from data
-- (aro-jobs/explain_engine.ts, _shared/explain/), and which plans include which kinds of jobs.
--
-- Apply after aro-jobs, ai-router and aro-assets are deployed. To switch the films off again:
--   update public.aro_engines set status = 'off' where id in ('explain.film', 'explain.video');
-- No credits while it is a preview.

insert into public.aro_engines (id, studio, label, status, credits_per_job, max_attempts, deadline_seconds, description) values
  ('explain.film', 'explain', 'Step-by-step explanation', 'preview', 0, 3, 900,
   'Shows how something technical works as a short moving drawing: the parts, how they are connected and what happens in each step. A concept drawing unless it comes from a tested design.'),
  ('explain.video', 'explain', 'Explanation as a video', 'preview', 0, 3, 3600,
   'Turns a step-by-step explanation into an MP4. Only steps that changed are rendered again.')
on conflict (id) do update set
  label = excluded.label, studio = excluded.studio, max_attempts = excluded.max_attempts,
  deadline_seconds = excluded.deadline_seconds, description = excluded.description;

-- Which plans include a kind of job, and how many a day (null = no daily limit). A kind of job without a row here is open to
-- everybody. It is empty on purpose: which plans include what is a decision of the owner. For example:
--   insert into public.aro_plan_engines values ('premium', 'explain.video', 20);
create table if not exists public.aro_plan_engines (
  plan_id     text not null references public.aro_plans (id) on delete cascade,
  engine_id   text not null references public.aro_engines (id) on delete cascade,
  daily_limit integer check (daily_limit is null or daily_limit > 0),
  primary key (plan_id, engine_id)
);
alter table public.aro_plan_engines enable row level security;
revoke all on public.aro_plan_engines from anon, authenticated;
grant all on public.aro_plan_engines to service_role;

-- Why a plan of jobs may not start for this user, in words for the user, or null. Failed and cancelled jobs don't count.
create or replace function public.aro_engine_refusal(p_user text, p_plan uuid)
returns text language plpgsql stable set search_path = public as $$
declare
  e record;
  r aro_plan_engines;
  v_plan text := aro_current_plan(p_user);
  v_names text;
  v_used integer;
begin
  if aro_is_free(p_user) then return null; end if;
  for e in select x.engine, n.label, count(*) as wanted from aro_jobs x join aro_engines n on n.id = x.engine
            where x.plan_id = p_plan and exists (select 1 from aro_plan_engines pe where pe.engine_id = x.engine)
            group by x.engine, n.label loop
    select * into r from aro_plan_engines where engine_id = e.engine and plan_id = v_plan;
    if r.engine_id is null then
      select string_agg(p.name, ' or ' order by p.sort) into v_names
        from aro_plan_engines pe join aro_plans p on p.id = pe.plan_id where pe.engine_id = e.engine and p.active;
      return format('%s is part of the %s plan. Nothing was started or charged.', e.label, coalesce(v_names, 'higher'));
    end if;
    if r.daily_limit is not null then
      select count(*) into v_used from aro_jobs
       where user_id = p_user and engine = e.engine and plan_id <> p_plan and created_at >= date_trunc('day', now())
         and state not in ('failed', 'cancelled', 'waiting_for_user_approval');
      if v_used + e.wanted > r.daily_limit then
        return format('%s: your plan includes %s a day, and today''s are used. Nothing was started or charged.', e.label, r.daily_limit);
      end if;
    end if;
  end loop;
  return null;
end $$;

-- Approving a plan: as in 20270116000000, and now the user's plan must include the kinds of jobs in it.
create or replace function public.aro_job_plan_approve(p_user text, p_plan uuid)
returns jsonb language plpgsql set search_path = public as $$
declare
  p aro_job_plans;
  j record;
  v_total integer;
  v_refused text;
begin
  select * into p from aro_job_plans where id = p_plan and user_id = p_user for update;
  if p.id is null then return jsonb_build_object('error', 'Plan not found.'); end if;
  if p.state = 'approved' then return jsonb_build_object('plan', aro_job_plan_json(p)); end if;
  if p.state <> 'proposed' then return jsonb_build_object('error', 'This plan was cancelled.'); end if;
  if (select count(*) from aro_jobs where user_id = p_user and state in ('queued', 'planning', 'running', 'processing', 'reviewing', 'waiting_for_dependency'))
     + (select count(*) from aro_jobs where plan_id = p_plan) > 20 then
    return jsonb_build_object('error', 'You have too many jobs running. Wait for some to finish or cancel them.');
  end if;
  -- What the user's plan includes (aro_plan_engines), before anything is charged or started.
  v_refused := aro_engine_refusal(p_user, p_plan);
  if v_refused is not null then return jsonb_build_object('error', v_refused, 'reason', 'plan', 'plan_id', p_plan); end if;
  -- Admins and testers on the free-access list: the jobs cost nothing (noted on the plan's jobs).
  if aro_is_free(p_user) then
    update aro_jobs set quote_credits = 0 where plan_id = p_plan and quote_credits > 0;
  end if;
  select coalesce(sum(quote_credits), 0) into v_total from aro_jobs where plan_id = p_plan;
  if v_total > 0 then
    begin
      perform aro_add_credits(p_user, -v_total, 'job_reserve', p_plan::text);
    exception when check_violation then
      return jsonb_build_object('error', format('This plan needs %s credits and you do not have enough.', v_total));
    end;
  end if;
  update aro_jobs set reserved_credits = quote_credits where plan_id = p_plan;
  for j in select x.id, e.deadline_seconds,
                  exists (select 1 from aro_job_dependencies d where d.job_id = x.id) as waits
             from aro_jobs x join aro_engines e on e.id = x.engine
            where x.plan_id = p_plan and x.state = 'waiting_for_user_approval' order by x.seq loop
    update aro_jobs set deadline_at = now() + make_interval(secs => j.deadline_seconds * 3) where id = j.id;
    perform aro_job_move(j.id, case when j.waits then 'waiting_for_dependency' else 'queued' end, 'Approved.');
  end loop;
  update aro_job_plans set state = 'approved', decided_at = now() where id = p_plan returning * into p;
  return jsonb_build_object('plan', aro_job_plan_json(p));
end $$;

-- Lists don't carry whole films, only that there is one; aro_asset_get does.
create or replace function public.aro_asset_json(a aro_assets, p_full boolean default false)
returns jsonb language sql stable set search_path = public as $$
  select jsonb_build_object(
    'id', a.id, 'project_id', a.project_id, 'kind', a.kind, 'title', a.title, 'source', a.source, 'source_ref', a.source_ref,
    'current_version', a.current_version, 'created_at', a.created_at, 'updated_at', a.updated_at,
    'mime', v.mime, 'bytes', v.bytes, 'meta', case when not p_full and v.meta ? 'film' then (v.meta - 'film') || '{"has_film": true}'::jsonb else v.meta end, 'has_file', v.storage_path is not null,
    'preview', left(v.inline_text, 280))
    || case when p_full then jsonb_build_object(
      'text', v.inline_text, 'prompt', v.prompt,
      'versions', (select coalesce(jsonb_agg(jsonb_build_object('version', x.version, 'mime', x.mime, 'bytes', x.bytes,
                     'has_file', x.storage_path is not null, 'created_at', x.created_at) order by x.version desc), '[]'::jsonb)
                   from aro_asset_versions x where x.asset_id = a.id),
      'links', (select coalesce(jsonb_agg(jsonb_build_object('to_asset', l.to_asset, 'to_version', l.to_version, 'relation', l.relation,
                  'title', t.title, 'kind', t.kind)), '[]'::jsonb)
                from aro_asset_links l join aro_assets t on t.id = l.to_asset
                where l.from_asset = a.id and l.from_version = a.current_version))
    else '{}'::jsonb end
  from aro_asset_versions v where v.asset_id = a.id and v.version = a.current_version
$$;

do $$
declare f text;
begin
  foreach f in array array['aro_engine_refusal(text, uuid)', 'aro_job_plan_approve(text, uuid)', 'aro_asset_json(public.aro_assets, boolean)'] loop
    execute format('revoke all on function public.%s from public, anon, authenticated', f);
    execute format('grant execute on function public.%s to service_role', f);
  end loop;
end $$;
