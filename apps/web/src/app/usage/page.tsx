'use client';

import { useCallback, useEffect, useState } from 'react';
import { Shell } from '@/components/Shell';
import { callFn } from '@/lib/api';
import { RequireAuth } from '@/lib/auth';

type Period = { requests: number; credits: number; tokens: number; areas: { chat: number; agent: number; job: number } };
type Usage = {
  credits: number;
  totals: { today: Period; month: Period };
  daily: { day: string; requests: number; credits: number; tokens: number }[];
  by_model: { model_id: string; name: string; requests: number; credits: number }[];
  jobs: { completed: number; credits: number };
  ledger: { delta: number; reason: string; model_id: string | null; at: string }[];
};
/** What ARO's tools did (stage 4 metering): ai-router "usage" → resources. */
type Resources = {
  days: number; calls: number; failed: number; by_kind: Record<string, number>;
  top_tools: { tool: string; calls: number; seconds: number }[];
};
type Overview = { plan?: { name: string }; models?: { id: string; name: string; included: boolean; daily_limit: number | null; used_today: number }[] };

const compact = (n: number) => (n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}k` : String(n));

const KINDS: [string, string][] = [
  ['search_request', 'Web searches'], ['web_fetch', 'Pages read'], ['sandbox_seconds', 'Sandbox time'],
  ['browser_seconds', 'Browser time'], ['gpu_seconds', 'GPU time'], ['service_call', 'Calls to connected services'],
  ['bridge_call', 'Calls to your computer'], ['tool_call', 'Other tool calls'],
];
const duration = (seconds: number) => {
  const s = Math.round(seconds);
  return s < 60 ? `${s}s` : s < 3600 ? `${Math.floor(s / 60)}m ${s % 60}s` : `${Math.floor(s / 3600)}h ${Math.floor((s % 3600) / 60)}m`;
};
const toolName = (t: string) => {
  const w = t.replace(/[_.]+/g, ' ').trim();
  return w ? w.charAt(0).toUpperCase() + w.slice(1) : 'Tool';
};

function ToolUse({ r }: { r: Resources }) {
  if (!r.calls) return <p className="text-sm text-text-muted">No tools used yet. When ARO searches the web, reads pages or works in ARO Code, it shows here.</p>;
  const rows = KINDS.filter(([k]) => (r.by_kind?.[k] ?? 0) > 0)
    .map(([k, label]) => {
      const q = r.by_kind[k] ?? 0;
      return [label, k.endsWith('_seconds') ? duration(q) : String(Math.round(q))];
    });
  return (
    <div className="text-sm">
      <div className="font-semibold">{r.calls} tool calls{r.failed ? ` · ${r.failed} failed` : ''}</div>
      <dl className="mt-2 space-y-1">
        {rows.map(([k, v]) => <div key={k} className="flex justify-between"><dt className="text-text-secondary">{k}</dt><dd>{v}</dd></div>)}
      </dl>
      {r.top_tools?.length > 0 && (
        <>
          <div className="mt-3 text-xs text-text-muted">Most used</div>
          <dl className="mt-1 space-y-1">
            {r.top_tools.slice(0, 5).map((t) => (
              <div key={t.tool} className="flex justify-between"><dt className="text-text-secondary">{toolName(t.tool)}</dt><dd>{t.calls} · {duration(t.seconds)}</dd></div>
            ))}
          </dl>
        </>
      )}
      <p className="mt-2 text-xs text-text-muted">Counted from the last {r.days || 30} days. Tool use itself isn&apos;t charged.</p>
    </div>
  );
}

function PeriodCard({ title, p }: { title: string; p: Period }) {
  const rows: [string, string][] = [
    ['Credits used', String(p.credits)], ['Tokens', compact(p.tokens)],
    ['Chat', String(p.areas.chat)], ['ARO Code', String(p.areas.agent)], ['Background jobs', String(p.areas.job)],
  ];
  return (
    <div className="rounded-2xl border border-border bg-surface p-4">
      <div className="font-semibold">{title}</div>
      <div className="mt-1 text-3xl font-bold">{p.requests}</div>
      <div className="text-xs text-text-muted">requests</div>
      <dl className="mt-3 space-y-1 text-sm">
        {rows.map(([k, v]) => (
          <div key={k} className="flex justify-between"><dt className="text-text-muted">{k}</dt><dd>{v}</dd></div>
        ))}
      </dl>
    </div>
  );
}

export default function UsagePage() {
  const [usage, setUsage] = useState<Usage | null>(null);
  const [resources, setResources] = useState<Resources | null>(null);
  const [overview, setOverview] = useState<Overview>({});
  const [error, setError] = useState('');

  const load = useCallback(async () => {
    setError('');
    try {
      const [u, o] = await Promise.all([
        callFn<{ usage: Usage; resources?: Resources | null }>('ai-router', 'usage', { days: 30 }),
        callFn<Overview>('ai-router', 'overview').catch(() => ({})),
      ]);
      setUsage(u.usage);
      setResources(u.resources ?? null);
      setOverview(o);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => { load(); }, [load]);

  const meters = (overview.models ?? []).filter((m) => m.included && (m.daily_limit ?? 0) > 0).slice(0, 4);
  const peak = Math.max(0, ...(usage?.daily ?? []).map((d) => d.requests));

  return (
    <RequireAuth>
      <Shell>
        <div className="mx-auto max-w-4xl p-6">
          <div className="mb-4 flex items-center justify-between">
            <h1 className="text-4xl font-bold">Usage</h1>
            <button type="button" onClick={load} className="rounded-full border border-border px-3 py-1 text-sm">Refresh</button>
          </div>
          {error && <p className="text-warning">{error}</p>}
          {!usage && !error && <p className="text-text-muted">Loading…</p>}
          {usage && (
            <div className="space-y-4">
              {overview.plan && <div className="font-semibold">Plan: {overview.plan.name}</div>}
              {meters.map((m) => {
                const share = Math.min(1, m.used_today / (m.daily_limit || 1));
                return (
                  <div key={m.id}>
                    <div className="flex justify-between text-sm"><span className="text-text-secondary">{m.name}</span><span>{m.used_today} of {m.daily_limit} today</span></div>
                    <div className="mt-1 h-2 rounded bg-raised"><div className={`h-2 rounded ${share >= 1 ? 'bg-warning' : 'bg-accent'}`} style={{ width: `${share * 100}%` }} /></div>
                  </div>
                );
              })}
              <div className="grid gap-4 sm:grid-cols-2">
                <PeriodCard title="Today" p={usage.totals.today} />
                <PeriodCard title="This month" p={usage.totals.month} />
              </div>
              <div className="rounded-2xl border border-border bg-surface p-4">
                <div className="mb-3 font-semibold">Last 30 days</div>
                <div className="flex h-24 items-end gap-px">
                  {usage.daily.map((d) => (
                    <div key={d.day} title={`${d.day}: ${d.requests} requests, ${d.credits} credits, ${compact(d.tokens)} tokens`}
                      className={`flex-1 rounded-sm ${d.requests ? 'bg-accent' : 'bg-raised'}`}
                      style={{ height: `${peak ? 2 + (94 * d.requests) / peak : 2}%` }} />
                  ))}
                </div>
                <div className="mt-1 text-xs text-text-muted">Busiest day: {peak} requests</div>
              </div>
              <div className="rounded-2xl border border-border bg-surface p-4">
                <div className="mb-2 font-semibold">By model this month</div>
                {usage.by_model.length === 0 && <p className="text-text-muted">Nothing yet this month.</p>}
                {usage.by_model.map((m) => (
                  <div key={m.model_id} className="flex justify-between py-1 text-sm">
                    <span>{m.name}</span><span className="text-text-secondary">{m.requests} requests{m.credits ? ` · ${m.credits} credits` : ''}</span>
                  </div>
                ))}
                <div className="mt-2 text-sm text-text-secondary">Background jobs: {usage.jobs.completed} finished · {usage.jobs.credits} credits</div>
              </div>
              {resources && (
                <div className="rounded-2xl border border-border bg-surface p-4">
                  <div className="mb-2 font-semibold">Tools ARO used for you</div>
                  <ToolUse r={resources} />
                </div>
              )}
              <div className="rounded-2xl border border-border bg-surface p-4">
                <div className="mb-2 font-semibold">Credits: {usage.credits}</div>
                {usage.ledger.length === 0 && <p className="text-text-muted">No credit changes yet.</p>}
                {usage.ledger.map((l, i) => (
                  <div key={i} className="flex justify-between py-1 text-sm">
                    <span className={l.delta > 0 ? 'text-success' : 'text-text-secondary'}>{l.delta > 0 ? `+${l.delta}` : l.delta}</span>
                    <span className="flex-1 px-3 text-text-secondary">{l.reason}{l.model_id ? ` · ${l.model_id}` : ''}</span>
                    <span className="text-xs text-text-muted">{new Date(l.at).toLocaleString()}</span>
                  </div>
                ))}
              </div>
              <p className="text-xs text-text-muted">Days are counted in UTC, the same days your plan&apos;s daily limits use.</p>
            </div>
          )}
        </div>
      </Shell>
    </RequireAuth>
  );
}
