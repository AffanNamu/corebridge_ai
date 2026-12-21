'use client';

import { AlertCircle, CheckCircle2, ChevronDown, ChevronRight, Clock, FileText, GitCommitHorizontal, GitPullRequest, ListChecks, MessageCircleQuestion, Paperclip, SendHorizontal, Sparkles, Square, X, XCircle } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useAuth } from '@/lib/auth';
import { type AgentEvent, changeRequestWord, connectionFor, DROPPED_CONNECTION_MESSAGE, eventText, isDroppedConnection, getAutoPackages, loadSession, platformOf, type Repo, runCode, saveSession, type Session, setAutoPackages, type Step } from '@/lib/code';
import { ChatResult } from './ChatResult';
import { AnswerActions } from './AnswerActions';
import { MessageQueue } from './MessageQueue';
import { takeStudioPrefill } from '@/lib/studio_hint';
import { MicButton, type MicHandle } from './MicButton';
import { warmAro } from '@/lib/api';
import { Markdown } from './Markdown';
import { Spinner, stepIcon, useTick } from './WorkSteps';
import { liveText, stepsSummary, TOOL_LABELS, toolIconKind, workedTime } from '@/lib/steps';
import { RepoPicker } from './RepoPicker';
import { ConnectCard, connectStep } from './ConnectCard';
import { EnvironmentStep, environmentStep } from './EnvironmentStep';
import { ServicesButton } from './ServiceConnections';
import { ToolsButton } from './ToolServers';
import { BackgroundBuilds } from './BackgroundBuilds';
import { carriedConversation, eventRepos, type OpenRepoEvent, type OpenRequest, takeHandOff } from '@/lib/open_repo';
import { AgentPlanCard, type Plan, planFrom } from './AgentPlanCard';
import { composeOutgoing, DOCUMENT_ACCEPT, type ImageAttachment, isLongPaste, lineCount, MAX_IMAGES, MAX_MESSAGE_CHARS, PASTED, readAttachment, type TextAttachment } from '@/lib/attachments';

/** A message waiting its turn while ARO works. */
interface Waiting { message: string; typed?: string; summary?: string; images?: { mimeType: string; data: string }[] }
interface Approval { id: string; summary: string; details: string[]; workspace: boolean }
interface Question { id: string; question: string; options: { label: string; description?: string; recommended: boolean }[]; plan: boolean }

const savedPlan = (s: Session): Plan | null => { try { return planFrom(s.stateJson ? JSON.parse(s.stateJson).plan : null); } catch { return null; } };

/** What ARO is waiting for in a saved task (from its checkpoint), so the buttons come back after a reload. */
function pendingFrom(s: Session): { approval: Approval | null; question: Question | null } {
  try {
    const run = s.stateJson ? JSON.parse(s.stateJson).run : null;
    if (s.status === 'awaiting_confirmation' && run?.phase === 'awaiting_confirmation') {
      return { approval: { id: run.callId ?? '', summary: run.summary ?? 'ARO wants to make a change', details: (run.details ?? []).map(String), workspace: !s.repo }, question: null };
    }
    if (s.status === 'awaiting_input' && run?.phase === 'awaiting_answer') return { approval: null, question: questionFrom(run, 'callId') };
  } catch { /* an unreadable checkpoint: nothing pending */ }
  return { approval: null, question: null };
}

function questionFrom(d: Record<string, unknown>, idKey = 'id'): Question {
  const opts = ((d.options as { label?: string; description?: string }[]) ?? []).filter((o) => o?.label);
  const rec = typeof d.recommended === 'number' ? d.recommended : -1;
  const list = opts.map((o, i) => ({ label: String(o.label), description: o.description, recommended: i === rec }));
  list.sort((a, b) => Number(b.recommended) - Number(a.recommended));
  return { id: String(d[idKey] ?? ''), question: String(d.question ?? ''), options: list, plan: d.kind === 'plan_approval' || d.name === 'set_plan' };
}

const toolName = (n: unknown) => String(n ?? 'tool').replace(/^mcp_/, '').replace(/_/g, ' ');

/** One code chat: ARO works in the chosen GitHub, GitLab or Bitbucket repository (or with your tools when there is none). The repository is
 *  picked at the top, like the model. Saved with the app's tasks, so it continues on either. */
export function CodeChat({ sessionId, repo, onRepoChange, onSaved, opened, onOpenRepo }: {
  sessionId: string | null;
  repo: Repo | null;
  onRepoChange: (repo: Repo | null) => void;
  onSaved: (id: string) => void;
  /** Opened from another chat ("open corebridge ai and …"): picks up the handed-off task and conversation. */
  opened?: boolean;
  /** ARO was asked to open another repository: open its chat, carrying this conversation. */
  onOpenRepo?: (req: OpenRequest) => void;
}) {
  const { user } = useAuth();
  const [session, setSession] = useState<Session | null>(null);
  const [steps, setSteps] = useState<Step[]>([]);
  const [draft, setDraft] = useState('');
  const [running, setRunning] = useState(false);
  // "Install packages without asking": saved on the account (shared with the app), off until loaded.
  const [autoPackages, setAuto] = useState(false);
  useEffect(() => {
    if (!user) return;
    let live = true;
    getAutoPackages(user.uid).then((on) => live && setAuto(on)).catch(() => undefined);
    return () => { live = false; };
  }, [user]);
  const changeAutoPackages = (on: boolean) => {
    setAuto(on);
    if (user) setAutoPackages(user.uid, on).catch(() => { setAuto(!on); setError("Couldn't save the setting. Try again."); });
  };
  /** The connect form a Connect card opened: 'source' (GitHub, GitLab, Bitbucket) or 'services' (Supabase, Firebase). */
  const [form, setForm] = useState<'source' | 'services' | null>(null);
  const [live, setLive] = useState<string | null>(null);
  // A long job goes on by itself: the next round starts when the last one is saved. The timer runs over all of them.
  const [goOn, setGoOn] = useState(false);
  const startedAt = useRef<number | null>(null);
  /** Messages sent while ARO was working, in order. The next one goes when the work is finished (`ready`). */
  const [queue, setQueue] = useState<Waiting[]>([]);
  const [ready, setReady] = useState(false);
  const stopAsked = useRef(false);
  const [approval, setApproval] = useState<Approval | null>(null);
  const [question, setQuestion] = useState<Question | null>(null);
  const [plan, setPlan] = useState<Plan | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [files, setFiles] = useState<TextAttachment[]>([]);
  const [images, setImages] = useState<ImageAttachment[]>([]);
  const picker = useRef<HTMLInputElement>(null);
  const abort = useRef<AbortController | null>(null);
  /** The waiting messages as text, for the chat of another repository ARO opens. */
  const waiting = useRef<string[]>([]);
  waiting.current = queue.map((q) => q.message);
  // A new task's id until its first state comes back, so a run cut off early is found on the server.
  const taskId = useRef<string | null>(null);
  // The message a dropped run was cut off on, sent again by Continue when no state came back during that run.
  const resendWith = useRef<{ message: string; images?: { mimeType: string; data: string }[] } | null>(null);
  const resendOnContinue = useRef(false);
  const bottom = useRef<HTMLDivElement>(null);
  // Opened from another chat: its repository (with its host and connection), task and conversation.
  const [opening, setOpening] = useState<OpenRequest | null>(null);
  const openingTaken = useRef(false);
  // The earlier conversation, sent with the first message only (cleared once the server keeps a state).
  const carried = useRef<{ text: string; from?: string } | null>(null);
  // The name fitted more than one repository: ARO asks which one.
  const [choices, setChoices] = useState<(OpenRequest & { repos: Repo[] }) | null>(null);
  const activeRepo = session ? session.repo : opening?.repo ?? repo;

  useEffect(() => {
    if (!sessionId) { setSession(null); setSteps([]); setApproval(null); setQuestion(null); setPlan(null); return; }
    if (session?.id === sessionId) return;
    loadSession(sessionId).then((s) => {
      if (!s) { setError('This task was not found.'); return; }
      setSession(s);
      setSteps(s.timeline);
      setPlan(savedPlan(s));
      const p = pendingFrom(s);
      setApproval(p.approval);
      setQuestion(p.question);
    }).catch((e) => setError(e instanceof Error ? e.message : String(e)));
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [sessionId]);

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }); }, [steps, live, approval, question]);
  useEffect(() => () => abort.current?.abort(), []);

  const run = useCallback(async (opts: {
    message?: string; continueRun?: boolean; confirm?: Record<string, unknown>; answer?: Record<string, unknown>; note?: string;
    /** A line shown before the user's message (e.g. "Opened acme/app from Workspace."). */
    lead?: Step;
    /** What the user typed (their bubble) and what was attached, when the message carries files or pictures. */
    typed?: string; summary?: string; images?: { mimeType: string; data: string }[];
    /** The next round of a long job, started by ARO itself. */
    auto?: boolean;
    /** The message waited in the queue: if it can't be sent, it goes back there. */
    waited?: boolean;
  }) => {
    if (!user || running) return;
    setError(null);
    // The user's message shows at once; the connection check below waits for the server and takes it back if it fails.
    const now = Date.now();
    const timeline = [...steps];
    const push = (step: Step) => { timeline.push(step); setSteps([...timeline]); };
    if (opts.lead) push(opts.lead);
    if (opts.message) push({ kind: 'user', text: opts.typed || opts.summary || opts.message, ...(opts.summary ? { detail: opts.summary } : {}), ok: true, at: now });
    if (opts.note) push({ kind: 'user', text: opts.note, ok: true, at: now });
    setRunning(true);
    setGoOn(false);
    setReady(false);
    if (!opts.auto || startedAt.current === null) startedAt.current = now;
    if (!opts.auto) stopAsked.current = false;
    setLive(opts.auto ? 'Carrying on…' : 'Starting…');
    let github: string | undefined;
    if (activeRepo) {
      const gh = await connectionFor(user.uid, activeRepo).catch(() => null);
      const takeBack = (message: string) => {
        setSteps(steps);
        setRunning(false);
        setLive(null);
        setError(message);
        if (opts.message && opts.waited) setQueue((q) => [{ message: opts.message!, typed: opts.typed, summary: opts.summary, images: opts.images }, ...q]);
        else if (opts.message) setDraft((d) => d || opts.typed || opts.message || '');
      };
      if (!gh) { takeBack(`Connect ${platformOf(activeRepo)} first: open the repository picker at the top.`); return; }
      if (gh.status === 'needs_reauth') { takeBack(`${platformOf(activeRepo)} refused your saved key. Connect it again from the repository picker.`); return; }
      github = gh.id;
    }
    let s: Session = session ?? {
      id: '', title: ((opts.typed || opts.message || 'Task').split('\n')[0] ?? 'Task').slice(0, 80), repo: activeRepo, status: 'idle', stateJson: null, timeline: [],
      workBranch: null, commitCount: 0, pullRequestUrl: null, createdAt: now, updatedAt: now,
    };
    const itemsBefore = timeline.length;
    setApproval(null);
    setQuestion(null);
    setChoices(null);
    let openEvent = null as OpenRepoEvent | null; // set in handle()
    const tools = new Map<string, number>();
    let status = 'idle';
    let goesOn = false;
    let stateJson = s.stateJson;
    let gotState = false;
    const resend = resendOnContinue.current && !!opts.continueRun && !opts.message && !opts.confirm && !opts.answer && !!resendWith.current;
    if (opts.message) resendWith.current = { message: opts.message, images: opts.images };
    resendOnContinue.current = false;
    const carriedMessage = !!opts.message || resend;
    if (!stateJson && (!opts.continueRun || !taskId.current)) taskId.current = crypto.randomUUID();
    const ctl = new AbortController();
    abort.current = ctl;
    try {
      for await (const e of runCode({
        uid: user.uid, repo: s.repo, github, message: resend ? resendWith.current?.message : opts.message, continueRun: opts.continueRun, confirm: opts.confirm, answer: opts.answer,
        state: stateJson ? JSON.parse(stateJson) : undefined, signal: ctl.signal, images: resend ? resendWith.current?.images : opts.images, autoPackages,
        sessionId: stateJson ? undefined : taskId.current ?? undefined, resend,
        ...(!stateJson && carried.current ? { carried: carried.current.text, carriedFrom: carried.current.from } : {}),
      })) {
        handle(e);
      }
    } catch (e) {
      if (ctl.signal.aborted) status = 'paused';
      else if (isDroppedConnection(e)) {
        // Not a failure of the task: the server saved its progress, so offer Continue.
        status = 'paused';
        resendOnContinue.current = carriedMessage && !gotState;
        push({ kind: 'status', text: DROPPED_CONNECTION_MESSAGE, ok: true, at: Date.now() });
      } else { status = 'error'; push({ kind: 'error', text: e instanceof Error ? e.message : String(e), ok: false, at: Date.now() }); }
    } finally {
      if (opts.message && !goesOn && !ctl.signal.aborted && status !== 'error' && timeline.length === itemsBefore) {
        // The run ended without a word (e.g. the model never started): say so instead of leaving a lone bubble.
        status = 'error';
        push({ kind: 'error', text: "ARO didn't answer this time, and nothing was changed. Send it again, or try later.", ok: false, at: Date.now() });
      }
      const next = goesOn && status === 'paused' && !!stateJson && !ctl.signal.aborted && !stopAsked.current;
      const took = Date.now() - (startedAt.current ?? Date.now());
      if (!next && status !== 'error' && took >= 5000) push({ kind: 'worked', text: `Worked for ${workedTime(took)}`, ok: true, at: Date.now() });
      s = { ...s, status, stateJson, timeline, updatedAt: Date.now() };
      // A new chat that only asked to open another repository isn't kept: the work goes on in that one.
      const openOnly = !!openEvent && !gotState && !session?.id;
      if (!openOnly) {
        try {
          const id = await saveSession(user.uid, s);
          s = { ...s, id };
          if (!session?.id) onSaved(id);
        } catch { /* the server keeps its own checkpoint; shown next time */ }
      }
      setSession(s);
      setRunning(false);
      setGoOn(next);
      // Finished (not stopped, failed, or waiting for an approval or an answer): the first waiting message is next.
      setReady(!next && !openEvent && status === 'idle' && !ctl.signal.aborted && !stopAsked.current);
      setLive(next ? 'Carrying on…' : null);
      if (!next) startedAt.current = null;
      abort.current = null;
      if (openEvent) {
        const repos = eventRepos(openEvent);
        const said = timeline.filter((t) => t.kind === 'user' || t.kind === 'text').map((t) => ({ who: t.kind === 'user' ? 'User' as const : 'ARO' as const, text: t.text }));
        const req = { task: openEvent.task ?? '', carried: carriedConversation(said.slice(0, -1)), carriedFrom: activeRepo ? `${activeRepo.owner}/${activeRepo.name}` : 'Workspace', waiting: waiting.current };
        if (repos.length === 1 && repos[0]) onOpenRepo?.({ ...req, repo: repos[0] });
        else if (repos.length > 1) setChoices({ ...req, repo: repos[0]!, repos });
      }
    }

    function handle(e: AgentEvent) {
      const at = Date.now();
      switch (e.type) {
        case 'status': setLive(eventText(e)); break;
        case 'plan': { const p = planFrom(e.plan); if (p) setPlan(p); break; }
        case 'tools': {
          const servers = (e.servers as { server: string; ok: boolean }[]) ?? [];
          setLive(servers.length ? `Tools: ${servers.map((x) => x.server + (x.ok ? '' : ' (not reachable)')).join(', ')}` : 'No tools connected');
          break;
        }
        case 'text': push({ kind: 'text', text: eventText(e), ok: true, at }); break;
        // check_connection: an account ARO needs isn't connected; the card has the Connect button.
        case 'connect': push(connectStep(e, at)); break;
        // What the project needs, what the sandbox has, and tools installed from ARO's catalogue.
        case 'environment': push(environmentStep(e, at)); break;
        case 'tool':
          tools.set(String(e.id ?? ''), timeline.length);
          push({ kind: 'tool', text: String(e.input ?? toolName(e.name)), detail: String(e.name ?? ''), ok: true, at });
          break;
        case 'task': {
          // One of the tasks ARO works on at the same time: one row, updated in place.
          const step: Step = { kind: 'task', text: String(e.title ?? 'Task'), detail: String(e.id ?? ''), input: typeof e.text === 'string' ? e.text : undefined, ok: e.state !== 'error', at,
            ...(e.state === 'running' ? {} : { output: workedTime(Number(e.ms) || 0) }) };
          const i = timeline.findLastIndex((t) => t.kind === 'task' && t.detail === step.detail);
          if (i < 0) push(step);
          else { timeline[i] = step; setSteps([...timeline]); }
          break;
        }
        case 'tool_result': {
          const i = tools.get(String(e.id ?? ''));
          if (i !== undefined && timeline[i]) {
            timeline[i] = { ...timeline[i], ok: e.ok === true, output: typeof e.output === 'string' ? e.output : undefined };
            setSteps([...timeline]);
          }
          break;
        }
        case 'commit':
          push({ kind: 'commit', text: String(e.message ?? ''), detail: `${String(e.sha ?? '').slice(0, 7)} → ${e.branch ?? ''}`, url: e.url as string | undefined, ok: true, at });
          break;
        case 'pull_request':
          s = { ...s, pullRequestUrl: (e.url as string) ?? s.pullRequestUrl };
          push({ kind: 'pr', text: `${changeRequestWord(activeRepo)} #${e.number}`, url: e.url as string | undefined, ok: true, at });
          break;
        case 'merged':
          push({ kind: 'pr', text: `Merged #${e.number} into ${activeRepo?.defaultBranch ?? 'the base branch'}`, url: e.url as string | undefined, ok: true, at });
          break;
        case 'image': push({ kind: 'image', text: `Picture from ${e.tool ?? 'a tool'}`, detail: e.label as string | undefined, url: e.url as string | undefined, ok: true, at }); break;
        case 'model': push({ kind: 'model', text: String(e.title ?? '3D model'), detail: e.asset_id as string | undefined, ok: true, at }); break;
        case 'job': push({ kind: 'job', text: String(e.title ?? '3D animation'), detail: e.job_id as string | undefined, output: String(e.minutes ?? ''), ok: true, at }); break;
        case 'review': {
          const issues = (e.issues as unknown[]) ?? [];
          const held = e.verdict === 'revise';
          push({ kind: 'review', text: held ? `Review held the commit back: ${issues.length} problem(s) to fix first` : issues.length ? `Review passed with ${issues.length} note(s)` : 'Review passed', ok: !held, at });
          break;
        }
        case 'verify':
          if (e.setup === true) push({ kind: 'review', text: `Tests did not run (${e.label ?? 'tests'}): installing packages failed${e.ok === false ? ', commit held back' : ''}`, ok: false, at });
          else if (e.ok == null) setLive(`Running ${e.label ?? 'tests'}…`);
          else push({ kind: 'review', text: e.ok ? `Tests passed (${e.label ?? 'tests'})` : `Tests failed (${e.label ?? 'tests'}): commit held back`, ok: e.ok === true, at });
          break;
        case 'question': {
          const q = questionFrom(e);
          setQuestion(q);
          push({ kind: 'question', text: q.question, ok: true, at });
          break;
        }
        case 'confirm': {
          const a = { id: String(e.id ?? ''), summary: eventText(e) || 'ARO wants to make a change', details: ((e.details as unknown[]) ?? []).map(String), workspace: !s.repo };
          setApproval(a);
          push({ kind: 'confirm', text: a.summary, detail: a.details.join('\n'), ok: true, at });
          break;
        }
        case 'error': status = 'error'; push({ kind: 'error', text: eventText(e), ok: false, at }); break;
        case 'open_repo': openEvent = e as OpenRepoEvent; push({ kind: 'text', text: eventText(e), ok: true, at }); break;
        case 'state': {
          const st = e.state as Record<string, unknown> | undefined;
          if (st) {
            gotState = true;
            carried.current = null;
            stateJson = JSON.stringify(st);
            const p = planFrom(st.plan);
            if (p) setPlan(p);
            s = { ...s, workBranch: (st.workBranch as string) ?? s.workBranch, commitCount: (st.commits as unknown[])?.length ?? s.commitCount, pullRequestUrl: ((st.pullRequest as { url?: string })?.url) ?? s.pullRequestUrl };
          }
          break;
        }
        case 'done': {
          const d = String(e.status ?? '');
          goesOn = e.auto === true;
          status = ['paused', 'awaiting_confirmation', 'awaiting_input'].includes(d) ? d : d === 'error' || d === 'failed' ? 'error' : 'idle';
          break;
        }
      }
    }
  }, [user, running, activeRepo, session, steps, onSaved, onOpenRepo]);

  useEffect(() => {
    if (goOn && !running && session) void run({ continueRun: true, auto: true });
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [goOn, running, session]);
  const busy = running || goOn;
  const sendNext = () => {
    const [next, ...rest] = queue;
    if (!next || busy) return;
    setQueue(rest);
    void run({ ...next, waited: true });
  };
  useEffect(() => {
    if (ready && !busy && queue.length) sendNext();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, busy, queue]);
  const stop = () => { stopAsked.current = true; setGoOn(false); abort.current?.abort(); if (!running) setLive(null); };

  // Opened from another chat: take the handed-off request once, then (with its repository active) start its task.
  useEffect(() => {
    if (!opened || !repo || sessionId || openingTaken.current) return;
    openingTaken.current = true;
    const req = takeHandOff(repo.owner, repo.name);
    if (!req) return;
    if (req.carried?.trim()) carried.current = { text: req.carried, ...(req.carriedFrom ? { from: req.carriedFrom } : {}) };
    if (req.waiting?.length) setQueue(req.waiting.map((message) => ({ message })));
    setOpening(req);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  const openingStarted = useRef(false);
  useEffect(() => {
    if (!opening || openingStarted.current || !user) return;
    openingStarted.current = true;
    const from = opening.carriedFrom ? ` from ${opening.carriedFrom}` : '';
    const name = `${opening.repo.owner}/${opening.repo.name}`;
    const lead: Step = { kind: 'status', text: `Opened ${name}${from}.${opening.task ? '' : ' What should ARO do here?'}`, ok: true, at: Date.now() };
    if (opening.task) run({ message: opening.task, lead });
    else setSteps([lead]);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [opening, user]);

  // From the chat's button to ARO Code, without a repository: the request is in the box, ready to send.
  useEffect(() => { if (!sessionId && !repo) { const t = takeStudioPrefill(); if (t) setDraft(t); } }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const mic = useRef<MicHandle>(null);
  // Wake ARO's model when Code Studio opens and when the user starts typing, so the first step starts sooner.
  useEffect(() => { warmAro(); }, []);

  /** Saves the user's 👍 / 👎 on one of ARO's answers with the task. */
  const rate = (index: number, rating: number | null) => {
    const next = steps.map((t, i) => (i === index ? { ...t, rating: rating ?? undefined } : t));
    setSteps(next);
    if (user && session?.id && !running) {
      const s = { ...session, timeline: next };
      setSession(s);
      saveSession(user.uid, s).catch(() => setError("Couldn't save your rating. Try again."));
    }
  };

  const send = () => {
    if (!draft.trim() && !files.length && !images.length) return;
    mic.current?.stop();
    if (images.length && !activeRepo) { setError('Pictures work in a repository task for now. Pick a repository at the top, or describe the picture.'); return; }
    const out = composeOutgoing(draft, files, images);
    if (out.text.length > MAX_MESSAGE_CHARS) { setError('That message is too long for one task (about 60k characters at most). Attach only the files that matter.'); return; }
    setDraft('');
    setFiles([]);
    setImages([]);
    const next = { message: out.text, typed: out.typed, summary: out.summary, images: out.images };
    if (busy) setQueue((q) => [...q, next]);
    else void run(next);
  };

  const attach = async (list: FileList | File[]) => {
    setError(null);
    let room = MAX_IMAGES - images.length;
    for (const file of Array.from(list)) {
      const got = await readAttachment(file);
      if ('error' in got) { setError(got.error); continue; }
      if ('image' in got) {
        if (room <= 0) { setError(`Attach at most ${MAX_IMAGES} pictures to one message.`); continue; }
        room--;
        setImages((xs) => [...xs, got.image]);
      } else setFiles((xs) => [...xs, got.file]);
    }
  };

  const empty = steps.length === 0 && !running;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <div className="glass flex flex-wrap items-center gap-2 rounded-none border-x-0 border-t-0 px-3 py-2.5 sm:px-4">
        <RepoPicker repo={activeRepo} disabled={running} onChange={onRepoChange} open={form === 'source'} onOpenChange={(o) => setForm(o ? 'source' : null)} />
        <ServicesButton disabled={running} open={form === 'services'} onOpenChange={(o) => setForm(o ? 'services' : null)} />
        <ToolsButton disabled={running} />
        {session?.pullRequestUrl && <a className="ml-auto flex items-center gap-1 text-sm text-accent-text" href={session.pullRequestUrl} target="_blank" rel="noreferrer"><GitPullRequest size={16} aria-hidden />{changeRequestWord(activeRepo)}</a>}
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-4 py-6">
        <div className="mx-auto max-w-3xl space-y-4">
          {plan && <div className="sticky top-0 z-10"><AgentPlanCard plan={plan} open={!!question?.plan && !running} /></div>}
          {empty && (
            <div className="py-10 text-center">
              <h1 className="text-2xl font-bold">{activeRepo?.isNew ? `What should ARO build in ${activeRepo.name}?` : activeRepo ? 'What should ARO do in this repository?' : 'What should ARO build?'}</h1>
              <p className="mx-auto mt-2 max-w-md text-text-secondary">
                {activeRepo?.isNew
                  ? 'Describe your idea: what it does, who it is for, and any technology you want. ARO writes README.md and PLAN.md first, then builds it step by step and pushes a branch.'
                  : activeRepo
                  ? 'ARO reads the code, makes the change, checks it and pushes a branch. It asks before anything risky.'
                  : 'No repository is connected. Pick one at the top to work in your GitHub, GitLab or Bitbucket code, or start here: ARO works with your connected tools.'}
              </p>
              {activeRepo && !session && (
                <label className="mx-auto mt-6 flex max-w-xl cursor-pointer items-start gap-3 rounded-card border border-border bg-surface p-3 text-left">
                  <input
                    type="checkbox" role="switch" data-testid="auto-packages" className="mt-1 h-4 w-4 accent-accent"
                    checked={autoPackages} onChange={(e) => changeAutoPackages(e.target.checked)}
                  />
                  <span>
                    <span className="block text-sm font-semibold">Install packages without asking</span>
                    <span className="block text-xs text-text-muted">
                      {autoPackages
                        ? 'New packages with no warning signs install in the sandbox without asking. Look-alike names, brand-new or rarely downloaded packages and other registries still ask.'
                        : "Off: ARO asks before adding a package your project doesn't use yet (well-known packages and your own dependencies install without asking)."}
                    </span>
                  </span>
                </label>
              )}
              {activeRepo && !session && <div className="mx-auto mt-6 max-w-xl"><BackgroundBuilds repo={activeRepo} /></div>}
            </div>
          )}
          {rowsOf(steps).map((row) => Array.isArray(row.items)
            ? <ToolGroup key={row.at} items={row.items} running={busy} last={row.at + row.items.length === steps.length} />
            : row.items.kind === 'connect'
            ? <ConnectCard key={row.at} step={row.items} onOpenForm={(p) => setForm(p === 'supabase' || p === 'firebase' ? 'services' : 'source')} />
            : <StepView key={row.at} step={row.items} running={busy} actions={row.items.kind === 'text' && isAnswer(steps, row.at, busy)} onRate={(r) => rate(row.at, r)} />)}
          {busy && live && <LiveLine text={live} startedAt={startedAt.current} />}
          {approval && !running && (
            <div className="rounded-card border border-accent/50 bg-accent/10 p-4">
              <div className="font-semibold">ARO is waiting for your approval</div>
              <p className="mt-1 text-sm text-text-secondary">{approval.summary}</p>
              {approval.details.length > 0 && (
                <ul className="mt-2 list-disc space-y-1 pl-5 text-sm text-text-muted">
                  {approval.details.map((d) => d.includes('\n')
                    // SQL or a rules diff: shown whole, in a box that scrolls.
                    ? <li key={d} className="list-none -ml-5"><pre className="max-h-56 overflow-auto whitespace-pre rounded-lg bg-surface p-2 font-mono text-xs text-text-secondary">{d}</pre></li>
                    : <li key={d} className={d.startsWith('⚠') ? 'text-warning' : undefined}>{d}</li>)}
                </ul>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <button className="btn-primary" onClick={() => run({ continueRun: true, confirm: { id: approval.id, approve: true }, note: `You approved: ${approval.summary}` })}>Approve</button>
                {approval.workspace && <button className="btn-ghost" onClick={() => run({ continueRun: true, confirm: { id: approval.id, approve: true, always: true }, note: `You approved (always): ${approval.summary}` })}>Always allow</button>}
                <button className="btn-ghost" onClick={() => run({ continueRun: true, confirm: { id: approval.id, approve: false }, note: `You declined: ${approval.summary}` })}>Decline</button>
              </div>
            </div>
          )}
          {question && !running && (
            <div className={`rounded-card border p-4 ${question.plan ? 'border-accent/50 bg-accent/10' : 'border-border bg-surface'}`}>
              <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-accent-text">
                {question.plan ? <ListChecks size={16} aria-hidden /> : <MessageCircleQuestion size={16} aria-hidden />}
                {question.plan ? 'Plan ready: needs your OK (see the plan above)' : 'ARO is asking'}
              </div>
              <div className="font-semibold">{question.question}</div>
              <div className="mt-3 flex flex-col gap-2">
                {question.options.map((o) => (
                  <button key={o.label} className="rounded-xl border border-border px-3 py-2 text-left hover:bg-raised" onClick={() => run({ continueRun: true, answer: { id: question.id, choice: o.label }, note: o.label })}>
                    <span className="font-semibold">{o.label}</span>{o.recommended && <span className="ml-2 text-xs text-accent-text">Recommended</span>}
                    {o.description && <span className="block text-sm text-text-muted">{o.description}</span>}
                  </button>
                ))}
              </div>
            </div>
          )}
          {choices && !running && (
            <div className="rounded-card border border-border bg-surface p-4">
              <div className="mb-1 flex items-center gap-2 text-xs font-semibold text-accent-text"><MessageCircleQuestion size={16} aria-hidden />Which repository?</div>
              <div className="mt-2 flex flex-col gap-2">
                {choices.repos.map((r) => (
                  <button key={`${r.provider ?? 'github'}:${r.host ?? ''}:${r.owner}/${r.name}`} className="rounded-xl border border-border px-3 py-2 text-left hover:bg-raised"
                    onClick={() => { const { repos: _all, ...req } = choices; setChoices(null); onOpenRepo?.({ ...req, repo: r }); }}>
                    <span className="font-semibold">{r.owner}/{r.name}</span>
                    <span className="block text-sm text-text-muted">{r.description || platformOf(r)}</span>
                  </button>
                ))}
              </div>
            </div>
          )}
          {!busy && !approval && !question && session && ['paused', 'awaiting_confirmation'].includes(session.status) && (
            <button className="btn-ghost" onClick={() => run({ continueRun: true })}>Continue where ARO stopped</button>
          )}
          {error && <p className="text-sm text-error">{error}</p>}
          <div ref={bottom} />
        </div>
      </div>
      <form className="p-3" onSubmit={(e) => { e.preventDefault(); send(); }}>
        <MessageQueue messages={queue.map((q) => q.typed || q.summary || q.message)} onRemove={(i) => setQueue((q) => q.filter((_, j) => j !== i))} onSendNext={busy ? undefined : sendNext} />
        <div className="glass mx-auto max-w-3xl rounded-[26px] p-2">
          {(images.length > 0 || files.length > 0) && (
            <div className="flex flex-wrap gap-2 px-1 pb-2">
              {images.map((img, i) => (
                <div key={`i${i}`} className="relative h-16 w-16 overflow-hidden rounded-lg border border-border">
                  {/* eslint-disable-next-line @next/next/no-img-element */}
                  <img src={`data:${img.mimeType};base64,${img.data}`} alt={img.name} className="h-full w-full object-cover" />
                  <button type="button" aria-label={`Remove ${img.name}`} className="absolute right-0.5 top-0.5 rounded-full bg-black/80 p-0.5 text-white"
                    onClick={() => setImages((xs) => xs.filter((_, j) => j !== i))}><X size={12} aria-hidden /></button>
                </div>
              ))}
              {files.map((f, i) => (
                <div key={`f${i}`} className="flex max-w-[16rem] items-center gap-2 rounded-xl bg-raised py-1.5 pl-2 pr-1">
                  <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-button text-on-accent"><FileText size={15} aria-hidden /></span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate text-sm font-semibold">{f.name}</span>
                    <span className="block truncate text-xs text-text-muted">{lineCount(f.text)} {lineCount(f.text) === 1 ? 'line' : 'lines'} · sent with your message</span>
                  </span>
                  <button type="button" aria-label={`Remove ${f.name}`} className="rounded-full p-1 text-text-muted hover:bg-surface"
                    onClick={() => setFiles((xs) => xs.filter((_, j) => j !== i))}><X size={14} aria-hidden /></button>
                </div>
              ))}
            </div>
          )}
          <div className="flex items-end gap-2">
          <input ref={picker} type="file" multiple hidden accept={`image/png,image/jpeg,image/webp,image/gif,${DOCUMENT_ACCEPT}`}
            onChange={(e) => { if (e.target.files) void attach(e.target.files); e.target.value = ''; }} />
          <button type="button" className="btn-ghost h-11 w-11 shrink-0 p-0" aria-label="Attach files or pictures" title="Attach files or pictures"
            onClick={() => picker.current?.click()}><Paperclip size={18} aria-hidden className="mx-auto" /></button>
          <textarea className="max-h-48 min-h-[44px] min-w-0 flex-1 resize-none bg-transparent px-2 py-2.5 text-[15px] leading-6 outline-none placeholder:text-text-muted" rows={1} value={draft}
            placeholder={busy ? 'Send more, ARO takes it next…' : activeRepo?.isNew ? 'Describe what to build…' : activeRepo ? 'Describe the change…' : 'Describe what to make…'}
            onPaste={(e) => {
              const pasted = Array.from(e.clipboardData.files);
              if (pasted.length) { e.preventDefault(); void attach(pasted); return; }
              const text = e.clipboardData.getData('text');
              // A long paste becomes a chip, like the chat, instead of filling the box.
              if (isLongPaste(text)) { e.preventDefault(); setFiles((xs) => [...xs, { name: PASTED, text: text.trim() }]); }
            }}
            onChange={(e) => { if (!draft && e.target.value) warmAro(); setDraft(e.target.value); }}
            onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); send(); } }} />
          <MicButton ref={mic} value={draft} onChange={setDraft} />
          {busy && <button type="button" className="btn-ghost h-11 w-11 shrink-0 p-0" aria-label="Stop" title="Stop" onClick={stop}><Square size={16} aria-hidden className="mx-auto" /></button>}
          <button className="btn-primary h-11 w-11 shrink-0 p-0" disabled={!draft.trim() && !files.length && !images.length} aria-label={busy ? 'Send when ARO finishes' : 'Send'}><SendHorizontal size={18} aria-hidden className="mx-auto" /></button>
          </div>
        </div>
      </form>
    </div>
  );
}

/** ARO's last words before the user's next message are the answer; what it said on the way there is a note. */
function isAnswer(steps: Step[], at: number, busy: boolean): boolean {
  const next = steps.slice(at + 1).find((t) => t.kind === 'user' || t.kind === 'text');
  return next ? next.kind === 'user' : !busy;
}

/** Tool steps in a row become one group; everything else is a row of its own. `at` is the step's place in the task. */
function rowsOf(steps: Step[]): { at: number; items: Step | Step[] }[] {
  const rows: { at: number; items: Step | Step[] }[] = [];
  steps.forEach((t, at) => {
    const last = rows[rows.length - 1];
    if (t.kind === 'tool' && last && Array.isArray(last.items)) last.items.push(t);
    else rows.push({ at, items: t.kind === 'tool' ? [t] : t });
  });
  return rows;
}

/** Several tool steps, folded into one line ("Read 4 files, edited 2 files"); open while ARO works on them. */
function ToolGroup({ items, running, last }: { items: Step[]; running: boolean; last: boolean }) {
  const [open, setOpen] = useState<boolean | null>(null);
  if (items.length === 1) return <StepView step={items[0]!} running={running} />;
  const shown = open ?? (running && last);
  const failed = items.filter((t) => !t.ok).length;
  const pending = running && items.some((t) => t.output === undefined);
  return (
    <div className="ml-8 rounded-xl border border-border text-sm">
      <button type="button" className="flex w-full items-center gap-2 px-3 py-2 text-left text-text-secondary" aria-expanded={shown} onClick={() => setOpen(!shown)}>
        {pending ? <Spinner /> : <CheckCircle2 size={14} aria-hidden className="shrink-0 text-text-muted" />}
        <span className="min-w-0 flex-1 truncate">{stepsSummary(items)}{failed > 0 && <span className="text-error"> · {failed} failed</span>}</span>
        {shown ? <ChevronDown size={14} aria-hidden /> : <ChevronRight size={14} aria-hidden />}
      </button>
      {shown && <div className="-ml-5 space-y-1.5 pb-2 pr-3">{items.map((t, i) => <StepView key={i} step={t} running={running} />)}</div>}
    </div>
  );
}

/** What ARO is doing now, with the time since the user's message ("1m 12s · Reading lib/main.dart"). */
function LiveLine({ text, startedAt }: { text: string; startedAt: number | null }) {
  useTick(true);
  const since = useRef({ text, at: Date.now() });
  if (since.current.text !== text) since.current = { text, at: Date.now() };
  return (
    <p role="status" className="flex items-center gap-2 text-sm text-text-secondary">
      <Spinner />
      <span className="min-w-0 truncate">
        {startedAt !== null && <span className="font-semibold tabular-nums text-accent-text">{workedTime(Date.now() - startedAt)} · </span>}
        {liveText(text, Date.now() - since.current.at)}
      </span>
    </p>
  );
}

function StepView({ step: t, running, actions = false, onRate }: { step: Step; running: boolean; actions?: boolean; onRate?: (rating: number | null) => void }) {
  switch (t.kind) {
    case 'user':
      return (
        <div className="flex justify-end">
          <div className="max-w-[85%] whitespace-pre-wrap rounded-2xl bg-button px-4 py-3 text-on-accent">
            {t.text}
            {t.detail && t.detail !== t.text && <span className="mt-1.5 flex items-center justify-end gap-1 text-xs opacity-85"><Paperclip size={12} aria-hidden />{t.detail}</span>}
          </div>
        </div>
      );
    case 'text':
      return (
        <div className="flex gap-3">
          <Sparkles size={18} aria-hidden className="mt-1 shrink-0 text-accent-text" />
          <div className="min-w-0 flex-1">
            <Markdown text={t.text} />
            {actions && t.text.trim() && <AnswerActions text={t.text} rating={t.rating} onRate={onRate} />}
          </div>
        </div>
      );
    case 'tool': {
      // An icon for what the step did (read, edit, run, search…); a spinner until its result comes back.
      const Icon = stepIcon(toolIconKind(t.detail));
      const label = TOOL_LABELS[t.detail ?? ''];
      const pending = running && t.output === undefined;
      return (
        <details className="ml-8 text-sm text-text-muted">
          <summary className="flex cursor-pointer list-none items-center gap-2">
            {pending ? <Spinner /> : t.ok ? <Icon size={14} aria-hidden className="shrink-0" /> : <XCircle size={14} aria-hidden className="shrink-0 text-error" />}
            {label && <span className="shrink-0 font-medium text-text-secondary">{label}</span>}
            <span className={`truncate ${label ? 'font-mono text-xs' : ''}`}>{t.text || toolName(t.detail)}</span>
          </summary>
          {t.output && <pre className="mt-1 max-h-64 overflow-auto whitespace-pre-wrap rounded-lg bg-surface p-2 text-xs">{t.output}</pre>}
        </details>
      );
    }
    case 'task': {
      const pending = running && t.output === undefined;
      return (
        <div className="ml-8 flex items-start gap-2.5 rounded-xl border border-border bg-surface px-3 py-2 text-sm">
          <span className="mt-0.5">{pending ? <Spinner /> : t.ok && t.output !== undefined ? <CheckCircle2 size={15} aria-hidden className="text-success" /> : <AlertCircle size={15} aria-hidden className="text-error" />}</span>
          <span className="min-w-0 flex-1">
            <span className="block font-semibold">{t.text}</span>
            {t.input && <span className="block truncate text-xs text-text-muted">{t.input}</span>}
          </span>
          {t.output && <span className="shrink-0 text-xs text-text-muted">{t.output}</span>}
        </div>
      );
    }
    case 'worked':
      return <p className="ml-8 flex items-center gap-2 text-xs text-text-muted"><Clock size={13} aria-hidden />{t.text}</p>;
    case 'commit':
    case 'pr':
      return (
        <div className="ml-8 flex items-center gap-2 text-sm">
          {t.kind === 'pr' ? <GitPullRequest size={16} aria-hidden className="text-accent-text" /> : <GitCommitHorizontal size={16} aria-hidden className="text-accent-text" />}
          {t.url ? <a href={t.url} target="_blank" rel="noreferrer" className="text-accent-text underline">{t.text}</a> : <span>{t.text}</span>}
          {t.detail && <span className="text-text-muted">{t.detail}</span>}
        </div>
      );
    case 'image':
      // eslint-disable-next-line @next/next/no-img-element
      return t.url ? <div className="ml-8"><img src={t.url} alt={t.detail ?? t.text} className="max-h-80 rounded-xl border border-border" /><p className="mt-1 text-xs text-text-muted">{t.detail ?? t.text}</p></div> : null;
    case 'model':
      return <div className="ml-8">{t.detail ? <ChatResult assetId={t.detail} /> : <p className="text-sm">{t.text}</p>}</div>;
    case 'job':
      return <p className="ml-8 text-sm text-text-secondary">{t.text}: rendering in the background{t.output ? ` (about ${t.output} min)` : ''}. It will be in your Library.</p>;
    case 'review':
      return <p className={`ml-8 flex items-center gap-2 text-sm ${t.ok ? 'text-text-secondary' : 'text-error'}`}>{t.ok ? <CheckCircle2 size={14} aria-hidden className="text-success" /> : <AlertCircle size={14} aria-hidden />}{t.text}</p>;
    case 'question':
      return <div className="flex gap-3"><MessageCircleQuestion size={18} aria-hidden className="mt-1 shrink-0 text-accent-text" /><div className="max-w-[85%] rounded-2xl rounded-tl-sm border border-border bg-surface px-4 py-2 text-sm">{t.text}</div></div>;
    case 'confirm':
      return <p className="ml-8 text-sm italic text-text-muted">{t.text}</p>;
    case 'environment':
      return <EnvironmentStep step={t} />;
    case 'error':
      return <p className="ml-8 flex items-center gap-2 text-sm text-error"><AlertCircle size={14} aria-hidden />{t.text}</p>;
    default:
      return t.text ? <p className="ml-8 text-sm text-text-muted">{t.text}</p> : null;
  }
}
