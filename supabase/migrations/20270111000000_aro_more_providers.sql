-- More AI providers (docs/ARO_SKILLS_PLATFORM.md, "More AI providers").
--
-- 1. Your own keys for the many-model providers in supabase/functions/_shared/llm/catalog.ts (OpenRouter, Amazon
--    Bedrock, Hugging Face, Together, Fireworks, Groq, Cerebras, DeepSeek, Mistral, xAI, Moonshot). The list of
--    providers lives in the functions now; the table only checks the id's form, so the next provider needs no
--    migration. Nothing else about the table changes: keys stay sealed, one per user and provider.
--
-- 2. ARO's own OpenRouter account can serve ARO's models (served_by 'openrouter'). aro_log_usage counts what
--    OpenRouter reported for the call (p_event.cost_usd) towards the daily budget, so the budget breaker and the
--    alerts cover it. The function is the one in 20261123000000_aro_cost_controls.sql with that one branch added.

alter table public.aro_provider_keys drop constraint if exists aro_provider_keys_provider_check;
alter table public.aro_provider_keys add constraint aro_provider_keys_provider_check
  check (provider ~ '^[a-z][a-z0-9_]{1,31}$');

create or replace function public.aro_log_usage(p_event jsonb)
returns jsonb
language plpgsql
set search_path = public
as $$
declare
  v_set     aro_cost_settings;
  v_in      integer := greatest(coalesce((p_event->>'input_tokens')::integer, 0), 0);
  v_out     integer := greatest(coalesce((p_event->>'output_tokens')::integer, 0), 0);
  v_ms      integer := greatest(coalesce((p_event->>'latency_ms')::integer, 0), 0);
  v_status  text := coalesce(p_event->>'status', 'ok');
  v_by      text := p_event->>'served_by';
  v_cost    numeric := 0;
  v_day     date := (now() at time zone 'utc')::date;
  v_before  numeric;
  v_after   numeric;
  v_alerts  jsonb := '[]'::jsonb;
  v_t       numeric;
begin
  select * into v_set from aro_cost_settings where id;
  -- What it cost *us*. Bring-your-own-key calls are paid by the user's key: a user's own OpenRouter key is
  -- provider 'openrouter'; ARO's account serving an ARO model is provider 'aro', served_by 'openrouter'.
  if v_status <> 'cache_hit' then
    if v_by = 'aro' then
      v_cost := v_ms / 1000.0 * v_set.gpu_usd_per_second;
    elsif v_by = 'fallback' then
      v_cost := (v_in * v_set.fallback_usd_per_mtok_in + v_out * v_set.fallback_usd_per_mtok_out) / 1e6;
    elsif v_by = 'openrouter' and p_event->>'provider' = 'aro' then
      -- ARO's own OpenRouter account: what OpenRouter reported for the call, else the backup model's token prices.
      if nullif(p_event->>'cost_usd', '') is not null then
        v_cost := greatest((p_event->>'cost_usd')::numeric, 0);
      else
        v_cost := (v_in * v_set.fallback_usd_per_mtok_in + v_out * v_set.fallback_usd_per_mtok_out) / 1e6;
      end if;
    end if;
  end if;

  insert into aro_usage_events (trace_id, user_id, surface, provider, model, served_by, aro_model,
                                input_tokens, output_tokens, cached_tokens, latency_ms, cost_usd, status)
  values ((p_event->>'trace_id')::uuid, p_event->>'user_id', p_event->>'surface', p_event->>'provider',
          p_event->>'model', v_by, p_event->>'aro_model', v_in, v_out,
          greatest(coalesce((p_event->>'cached_tokens')::integer, 0), 0), v_ms, v_cost, v_status);

  insert into aro_spend_daily (day) values (v_day) on conflict do nothing;
  select cost_usd into v_before from aro_spend_daily where day = v_day for update;
  update aro_spend_daily set cost_usd = cost_usd + v_cost, calls = calls + 1 where day = v_day
  returning cost_usd into v_after;

  if v_cost > 0 and v_set.daily_budget_usd > 0 then
    foreach v_t in array v_set.alert_thresholds loop
      if v_before < v_t * v_set.daily_budget_usd and v_after >= v_t * v_set.daily_budget_usd then
        insert into aro_budget_alerts (day, threshold, spent_usd) values (v_day, v_t, v_after)
        on conflict do nothing;
        if found then
          v_alerts := v_alerts || jsonb_build_object('threshold', v_t, 'spent_usd', round(v_after, 4),
                                                     'budget_usd', v_set.daily_budget_usd);
        end if;
      end if;
    end loop;
  end if;

  return jsonb_build_object('cost_usd', round(v_cost, 6), 'spent_today_usd', round(v_after, 6),
                            'budget_usd', v_set.daily_budget_usd, 'alerts', v_alerts);
end $$;
