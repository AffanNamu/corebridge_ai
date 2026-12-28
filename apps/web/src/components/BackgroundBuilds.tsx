'use client';

import { confirm } from '@/lib/pidgin';
import { CheckCircle2, Circle, CircleDashed, Cloud, ExternalLink, GitCommitHorizontal, GitPullRequest, MinusCircle, Pause, Send } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { callFn, type Job } from '@/lib/api';
import { useAuth } from '@/lib/auth';
import { changeRequestWord, connectionFor, platformOf, type Repo, repoName } from '@/lib/code';
import { jobWord, plainOf } from '@/lib/jobStates';
import { Markdown } from './Markdown';
import { type ProofPicture, ProofPictures } from './ProofPictures';

/** A background build's live output (supabase/functions/aro-jobs/code_engine.ts). */
interface BuildOutput {
  status?: string;
  repo?: string;
  branch?: string | null;
  plan?: { goal: string; steps: { title: string; status: string }[] } | null;
  commits?: { sha: string; url: string; message: string }[];
  pull_request?: { number: number; url: string } | null;
  waiting?: {
    kind: 'question' | 'confirm';
    id: string;
    text: string;
    options?: { label: string; description?: string }[];
    recommended?: number;
    details?: string[];
    plan_approval?: boolean;
    own?: 'budget' | 'paused';
  } | null;
  summary?: string | null;
  report?: string;
  usage?: { calls: number; input_tokens: number; output_tokens: number; cost_usd: number } | null;
  brief?: { goal: string; owns: string; limits: string[]; done: string[] };
  budget_usd?: number;
  near_limit?: boolean;
  pictures?: ProofPicture[];
  no_picture?: string | null;
  notes?: { text: string }[];
}
type Build = Job & { output?: BuildOutput | null };

const ACTIVE = new Set(['queued', 'planning', 'running', 'processing', 'reviewing']);
/** US dollars of model use after which a build stops and asks. */
const LIMITS = [0.5, 1, 3, 10];

const repoOf = (b: Build) => (b.output?.repo ?? b.title.split(' · ')[0] ?? '').toLowerCase();
const waitingFor = (b: Build) => (b.state === 'waiting_for_user_approval' ? b.output?.waiting ?? null : null);

/** One entry of the audit log (aro_audit_list). */
interface Activity {
  at: string;
  actor: 'user' | 'aro' | 'system';
  action: string;
  target?: string | null;
  detail?: Record<string, unknown>;
}

/** An audit entry in plain words. */
export function activityText(a: Activity): string {
  const d = a.detail ?? {};
  const t = a.target ?? '';
  switch (a.action) {
    case 'build.started': return `You started the build on ${t || 'the repository'}`;
    case 'secret.stored': return 'Your key was stored, encrypted for this build only';
    case 'secret.used': return `ARO used your key (round ${String(d.round ?? '?')})`;
    case 'secret.deleted': return 'Your key was deleted';
    case 'build.waiting': return t ? `ARO waited for you: ${t}` : 'ARO waited for you';
    case 'build.answered': return `You answered: ${String(d.answer ?? '')}`;
    case 'build.approved': return t ? `You approved: ${t}` : 'You approved what ARO asked';
    case 'build.declined': return t ? `You declined: ${t}` : 'You declined what ARO asked';
    case 'build.recovered': return 'ARO picked up where a cut-off round left off';
    case 'github.commit': return `ARO committed "${String(d.message ?? '')}" to ${t}`;
    case 'github.pull_request': return 'ARO opened a pull request (merge request on GitLab)';
    case 'source.blocked': return `ARO was stopped from doing this: ${String(d.why ?? t)}`;
    case 'source.stopped': return 'A change was not made because the build had stopped';
    case 'github.blocked': return `ARO was stopped from doing this on GitHub: ${String(d.why ?? t)}`;
    case 'github.stopped': return 'A GitHub change was not made because the build had stopped';
    case 'build.paused': return 'You paused the build';
    case 'build.finished': return 'The build finished';
    case 'build.failed': return 'The build stopped with work left';
    case 'job.cancelled': return 'You stopped the build';
    default: return a.action;
  }
}

/** Model use so far, e.g. "Model use: 12 calls · 43k tokens · about $0.04". */
export function usageText(u: NonNullable<BuildOutput['usage']>): string {
  const tokens = (u.input_tokens ?? 0) + (u.output_tokens ?? 0);
  const t = tokens >= 1_000_000 ? `${(tokens / 1_000_000).toFixed(1)}M` : tokens >= 1000 ? `${Math.round(tokens / 1000)}k` : String(tokens);
  const cost = u.cost_usd > 0 ? ` · about $${u.cost_usd < 0.01 ? u.cost_usd.toFixed(4) : u.cost_usd.toFixed(2)}` : '';
  return `Model use: ${u.calls} call${u.calls === 1 ? '' : 's'} · ${t} tokens${cost}`;
}

/** ARO Code builds on ARO's servers (docs/ARO_CODE_BACKGROUND.md): they go on with the page closed. */
export function BackgroundBuilds({ repo }: { repo: Repo }) {
  const { user } = useAuth();
  const [builds, setBuilds] = useState<Build[] | null>(null);
  const [task, setTask] = useState('');
  const [fromScratch, setFromScratch] = useState(!!repo.isNew);
  const [limit, setLimit] = useState(1);
  const [busy, setBusy] = useState(false);
  const [told, setTold] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [report, setReport] = useState<string | null>(null);
  const [activity, setActivity] = useState<Activity[] | 'loading' | null>(null);
  // One id per build request: a retry of the same text reuses it, so the server starts the build once.
  const request = useRef<{ text: string; id: string } | null>(null);

  const load = useCallback(async () => {
    try {
      const r = await callFn<{ jobs: Build[] }>('aro-jobs', 'job_list', { engine: 'code.project', limit: 30 });
      setBuilds(r.jobs.filter((b) => repoOf(b) === repoName(repo).toLowerCase()));
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, [repo]);

  useEffect(() => { load(); }, [load]);
  // While a build is working, check every 10 seconds (checking also moves it along on the server).
  useEffect(() => {
    if (!builds?.some((b) => ACTIVE.has(b.state))) return;
    const t = setTimeout(load, 10_000);
    return () => clearTimeout(t);
  }, [builds, load]);

  /** The build that is working on this repository now: a new idea joins it instead of starting a second one. */
  const running = builds?.find((b) => ACTIVE.has(b.state) || waitingFor(b));

  /** Says something to a running build, in the owner's own words. */
  const tell = async (b: Build, text: string) => {
    setError(null);
    try {
      await callFn('aro-jobs', 'job_note', { id: b.id, text });
      setTold(waitingFor(b) ? 'Sent. ARO reads it after you answer its question.' : 'Sent. ARO reads it within about two minutes.');
      return true;
    } catch (e) {
      setError(`Couldn't send it: ${e instanceof Error ? e.message : String(e)}`);
      return false;
    }
  };

  const pause = async (b: Build) => {
    try {
      await callFn('aro-jobs', 'job_note', { id: b.id, pause: true });
      setTold('It pauses as soon as its current step is saved.');
    } catch (e) {
      setError(`Couldn't pause it: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const accept = async (b: Build) => {
    try {
      await callFn('aro-jobs', 'job_accept', { id: b.id });
      await load();
    } catch (e) {
      setError(`Couldn't save it: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  /** Starts a build. A change to a finished one goes on from its branch. */
  const start = async (said = task, from?: Build) => {
    if (!user || !said.trim()) return;
    if (!from && running) {
      setBusy(true);
      if (await tell(running, said.trim())) setTask('');
      setBusy(false);
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const gh = await connectionFor(user.uid, repo);
      if (!gh) throw new Error(`Connect ${platformOf(repo)} first.`);
      const text = said.trim();
      const first = text.split('\n')[0] ?? '';
      const base = from?.output?.branch || repo.defaultBranch;
      if (request.current?.text !== text) request.current = { text, id: crypto.randomUUID() };
      await callFn('aro-jobs', 'job_submit', {
        engine: 'code.project',
        title: `${repoName(repo)} · ${first.length > 120 ? `${first.slice(0, 119)}…` : first}`,
        input: { repo: { owner: repo.owner, name: repo.name }, message: text, budget_usd: limit, ...(fromScratch && !from ? { new_project: true } : {}), ...(base ? { base_branch: base } : {}) },
        // The server keeps an encrypted copy of the connection's key for this build only, deleted when it ends.
        connection_id: gh.id,
        request_id: request.current.id,
      });
      request.current = null;
      if (!from) setTask('');
      await load();
    } catch (e) {
      setError(`Couldn't start it: ${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setBusy(false);
    }
  };

  const reply = async (b: Build, r: Record<string, unknown>) => {
    try {
      await callFn('aro-jobs', 'job_reply', { id: b.id, reply: r });
      await load();
    } catch (e) {
      setError(`Couldn't send it: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

  const stop = async (b: Build) => {
    if (!confirm(`Stop this build? Commits ARO already pushed stay on ${platformOf(repo)}.`)) return;
    await callFn('aro-jobs', 'job_cancel', { id: b.id }).catch(() => {});
    await load();
  };

  const showActivity = async (b: Build) => {
    setActivity('loading');
    try {
      const r = await callFn<{ entries: Activity[] }>('aro-jobs', 'audit_list', { job_id: b.id, limit: 100 });
      setActivity(r.entries);
    } catch (e) {
      setActivity(null);
      setError(`Couldn't load the activity: ${e instanceof Error ? e.message : String(e)}`);
    }
  };

    return (
    <div className="rounded-card border border-border bg-surface p-4 text-left">
      <div className="flex items-center gap-2 font-semibold"><Cloud size={18} aria-hidden />Build in the background</div>
      <p className="mt-1 text-sm text-text-secondary">
        For big jobs: ARO works through its whole plan on its servers and pushes commits to a branch, even with this page closed.
        It stops and asks when it needs a decision, and says plainly what it finished and what it didn&apos;t. Model use counts against your plan.
      </p>
      <textarea
        className="input mt-3 min-h-24 w-full"
        value={task}
        onChange={(e) => setTask(e.target.value)}
        placeholder={fromScratch ? "Describe what to build: features, who it's for, any tech you want…" : 'Describe the work, e.g. "Add sign-in with email and a profile page"'}
      />
      <label className="mt-2 flex items-center gap-2 text-sm text-text-secondary">
        <input type="checkbox" checked={fromScratch} onChange={(e) => setFromScratch(e.target.checked)} />
        New project: README.md and PLAN.md first, then build phase by phase
      </label>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button className="btn-primary" disabled={busy || !task.trim()} onClick={() => start()}>
          {busy ? (running ? 'Sending…' : 'Starting…') : running ? 'Add to the running build' : 'Build in background'}
        </button>
        {!running && (
          <label className="flex items-center gap-2 text-sm text-text-secondary">
            Ask me at
            <select className="input h-11 w-auto py-0" value={limit} onChange={(e) => setLimit(Number(e.target.value))} aria-label="Money limit for this build">
              {LIMITS.map((l) => <option key={l} value={l}>{`$${l.toFixed(2)}`}</option>)}
            </select>
          </label>
        )}
      </div>
      {error && <p className="mt-2 text-sm text-warning">{error}</p>}
      {told && <p role="status" className="mt-2 text-sm text-success">{told}</p>}
      <div className="mt-4 space-y-3">
        {builds?.map((b) => <BuildCard key={b.id} build={b} repo={repo} onReply={(r) => reply(b, r)} onStop={() => stop(b)} onReport={setReport} onActivity={() => showActivity(b)}
          onTell={(text) => tell(b, text)} onPause={() => pause(b)} onAccept={() => accept(b)} onChange={(text) => start(text, b)} />)}
      </div>
      {report && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setReport(null)}>
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-card bg-surface p-5" onClick={(e) => e.stopPropagation()}>
            <Markdown text={report} />
            <button className="btn-ghost mt-4" onClick={() => setReport(null)}>Close</button>
          </div>
        </div>
      )}
      {activity && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4" onClick={() => setActivity(null)}>
          <div className="max-h-[85vh] w-full max-w-2xl overflow-y-auto rounded-card bg-surface p-5" onClick={(e) => e.stopPropagation()}>
            <p className="font-semibold">Activity</p>
            <p className="mt-1 text-xs text-text-muted">Everything important this build did, newest first. Your key itself is never shown or logged.</p>
            {activity === 'loading' ? <p className="mt-3 text-sm text-text-muted">Loading…</p> : activity.length === 0 ? (
              <p className="mt-3 text-sm text-text-secondary">Nothing yet.</p>
            ) : (
              <ul className="mt-3 space-y-2 text-sm">
                {activity.map((a, i) => (
                  <li key={i} className="flex gap-3">
                    <span className="w-28 shrink-0 text-xs text-text-muted">{new Date(a.at).toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })}</span>
                    <span className={a.action === 'github.blocked' ? 'text-error' : 'text-text-secondary'}>{activityText(a)}</span>
                  </li>
                ))}
              </ul>
            )}
            <button className="btn-ghost mt-4" onClick={() => setActivity(null)}>Close</button>
          </div>
        </div>
      )}
    </div>
  );
}

export function BuildCard({ build: b, repo, onReply, onStop, onReport, onActivity, onTell, onPause, onAccept, onChange }: {
  build: Build;
  repo: Repo;
  onReply: (r: Record<string, unknown>) => void;
  onStop: () => void;
  onReport: (md: string) => void;
  onActivity: () => void;
  onTell: (text: string) => Promise<boolean>;
  onPause: () => void;
  onAccept: () => void;
  onChange: (text: string) => void;
}) {
  const [answer, setAnswer] = useState('');
  const [note, setNote] = useState('');
  const o = b.output ?? {};
  const w = waitingFor(b);
  const steps = o.plan?.steps ?? [];
  const done = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const plain = plainOf(b);
  const tone = plain === 'done' ? 'text-success' : plain === 'failed' ? 'text-error' : plain === 'stopped' || plain === 'needs_you' || plain === 'paused' ? 'text-warning' : 'text-accent-text';
  /** While it works, your words join it; when it is ready to check, they start the next round from its branch. */
  const say = async (e: React.FormEvent) => {
    e.preventDefault();
    const text = note.trim();
    if (!text) return;
    if (plain === 'ready') onChange(text);
    else if (!(await onTell(text))) return;
    setNote('');
  };
  const what = b.title.includes(' · ') ? b.title.split(' · ').slice(1).join(' · ') : b.title;
  return (
    <div className="rounded-xl border border-border p-3">
      <div className="flex items-center gap-2 text-sm">
        {ACTIVE.has(b.state) ? <CircleDashed size={14} className="animate-spin text-accent-text" aria-hidden /> : <Circle size={10} className={tone} aria-hidden />}
        <span className={`font-semibold ${tone}`}>{jobWord(b)}</span>
        <span className="ml-auto text-xs text-text-muted">{new Date(b.created_at).toLocaleString()}</span>
      </div>
      <div className="mt-1 font-semibold">{what}</div>
      {ACTIVE.has(b.state) && b.stage && <p className="text-sm text-text-secondary">{b.stage}</p>}
      {b.state === 'failed' && b.error_message && <p className="text-sm text-error">{b.error_message}</p>}
      {o.brief && (
        <details className="mt-1 text-sm text-text-secondary">
          <summary className="cursor-pointer py-1 text-text-muted">What ARO works by</summary>
          <p className="mt-1"><span className="font-semibold">It owns:</span> {o.brief.owns}</p>
          <p className="mt-1 font-semibold">Limits</p>
          <ul className="list-disc pl-5">{o.brief.limits.map((x) => <li key={x}>{x}</li>)}</ul>
          <p className="mt-1 font-semibold">Finished means</p>
          <ul className="list-disc pl-5">{o.brief.done.map((x) => <li key={x}>{x}</li>)}</ul>
        </details>
      )}
      <ProofPictures pictures={o.pictures ?? []} />
      {o.no_picture && <p className="mt-2 text-sm text-warning">{o.no_picture}</p>}
      {steps.length > 0 && (
        <div className="mt-2">
          <div className="h-1 rounded bg-raised"><div className="h-1 rounded bg-accent" style={{ width: `${(done / steps.length) * 100}%` }} /></div>
          <p className="mt-1 text-xs text-text-muted">Plan: {done} of {steps.length} steps done</p>
          <ul className="mt-1 space-y-0.5 text-sm text-text-secondary">
            {steps.map((s, i) => (
              <li key={i} className="flex items-start gap-1.5">
                {s.status === 'done' ? <CheckCircle2 size={15} className="mt-0.5 text-success" aria-hidden /> : s.status === 'skipped' ? <MinusCircle size={15} className="mt-0.5" aria-hidden />
                  : s.status === 'in_progress' ? <CircleDashed size={15} className="mt-0.5 text-accent-text" aria-hidden /> : <Circle size={15} className="mt-0.5 text-text-muted" aria-hidden />}
                {s.title}
              </li>
            ))}
          </ul>
        </div>
      )}
      {w && (
        <div className="mt-3 rounded-xl border border-accent/50 bg-accent/10 p-3">
          <div className="text-xs text-text-muted">{w.own === 'paused' ? 'You paused it' : w.own === 'budget' ? 'Its limit is reached' : w.kind === 'question' ? (w.plan_approval ? 'ARO wants your OK on its plan' : 'ARO asks') : 'ARO wants to go ahead with this'}</div>
          <div className="font-semibold">{w.text}</div>
          {(w.details ?? []).length > 0 && <ul className="mt-1 list-disc pl-5 text-sm text-text-muted">{w.details!.slice(0, 8).map((d) => <li key={d}>{d}</li>)}</ul>}
          {w.kind === 'question' ? (
            <>
              <div className="mt-2 flex flex-wrap gap-2">
                {(w.options ?? []).map((op, i) => (
                  <button key={op.label} className="btn-ghost" onClick={() => onReply({ choice: op.label })}>{op.label}{i === w.recommended ? ' (recommended)' : ''}</button>
                ))}
              </div>
              <form className="mt-2 flex gap-2" onSubmit={(e) => { e.preventDefault(); if (answer.trim()) onReply({ choice: answer.trim() }); }}>
                <input className="input flex-1" value={answer} onChange={(e) => setAnswer(e.target.value)} placeholder="Or write your answer" />
                <button className="btn-ghost" type="submit">Send</button>
              </form>
            </>
          ) : (
            <div className="mt-2 flex gap-2">
              <button className="btn-primary" onClick={() => onReply({ approve: true })}>{w.own === 'paused' ? 'Continue' : w.own === 'budget' ? 'Go on' : 'Approve'}</button>
              {w.own !== 'paused' && <button className="btn-ghost" onClick={() => onReply({ approve: false })}>{w.own === 'budget' ? 'End it here' : 'Decline'}</button>}
            </div>
          )}
        </div>
      )}
      {(o.commits ?? []).length > 0 && (
        <div className="mt-2 text-sm">
          <p className="text-xs text-text-muted">{o.commits!.length} commit{o.commits!.length === 1 ? '' : 's'}{o.branch ? ` on ${o.branch}` : ''}</p>
          {o.commits!.slice(-3).reverse().map((c) => (
            <a key={c.sha} href={c.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 truncate font-mono text-text-secondary hover:text-accent-text">
              <GitCommitHorizontal size={14} className="shrink-0" aria-hidden />{c.sha.slice(0, 7)} {c.message.split('\n')[0]}
            </a>
          ))}
        </div>
      )}
      {(o.notes ?? []).length > 0 && (
        <div className="mt-2 text-sm">
          <p className="text-xs text-text-muted">What you added on the way</p>
          {o.notes!.slice(-3).map((n, i) => <p key={i} translate="no" className="line-clamp-2 text-text-secondary">{n.text}</p>)}
        </div>
      )}
      {o.usage && o.usage.calls > 0 && (
        <p className={`mt-2 text-xs ${o.near_limit ? 'text-warning' : 'text-text-muted'}`}>{usageText(o.usage)}{o.budget_usd ? ` · asks you at $${o.budget_usd.toFixed(2)}` : ''}</p>
      )}
      {b.state === 'completed' && o.summary && <p className="mt-2 line-clamp-6 text-sm text-text-secondary">{o.summary}</p>}
      {(ACTIVE.has(b.state) || plain === 'paused' || plain === 'ready') && (
        <form className="mt-3 flex gap-2" onSubmit={say}>
          <input className="input flex-1" value={note} onChange={(e) => setNote(e.target.value)} maxLength={4000}
            placeholder={plain === 'ready' ? 'What should change?' : 'Tell ARO something'} aria-label={plain === 'ready' ? 'What should change?' : 'Tell ARO something'} />
          <button className="btn-ghost flex h-11 w-11 items-center justify-center p-0" type="submit" aria-label="Send" disabled={!note.trim()}><Send size={16} aria-hidden /></button>
        </form>
      )}
      <div className="mt-2 flex flex-wrap items-center gap-3 text-sm">
        {plain === 'ready' && <button className="btn-primary" onClick={onAccept}>Looks good</button>}
        {ACTIVE.has(b.state) && <button className="flex items-center gap-1 text-text-secondary" onClick={onPause}><Pause size={14} aria-hidden />Pause</button>}
        {o.pull_request?.url && <a className="flex items-center gap-1 text-accent-text" href={o.pull_request.url} target="_blank" rel="noreferrer"><GitPullRequest size={15} aria-hidden />{changeRequestWord(repo)}</a>}
        {o.report && <button className="text-accent-text" onClick={() => onReport(o.report!)}>Report</button>}
        <button className="text-text-secondary" onClick={onActivity}>Activity</button>
        <a className="flex items-center gap-1 text-text-secondary" href={`https://${repo.host ?? 'github.com'}/${repoName(repo)}`} target="_blank" rel="noreferrer"><ExternalLink size={14} aria-hidden />Open on {platformOf(repo)}</a>
        {!['completed', 'failed', 'cancelled'].includes(b.state) && <button className="text-error" onClick={onStop}>Stop</button>}
      </div>
    </div>
  );
}
