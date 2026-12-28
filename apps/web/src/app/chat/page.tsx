'use client';

import { confirm } from '@/lib/pidgin';
import {
  addDoc, collection, deleteField, doc, limit, onSnapshot, orderBy, query, setDoc, updateDoc, where,
} from 'firebase/firestore';
import Link from 'next/link';
import { useRouter, useSearchParams } from 'next/navigation';
import { Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { AssetDialog } from '@/components/AssetDialog';
import { Markdown } from '@/components/Markdown';
import { WorkSteps } from '@/components/WorkSteps';
import { AnswerActions } from '@/components/AnswerActions';
import { MicButton, type MicHandle } from '@/components/MicButton';
import { LiveScreen } from '@/components/visual/LiveScreen';
import { MessageQueue } from '@/components/MessageQueue';
import { RepoDialog } from '@/components/RepoPicker';
import { Shell } from '@/components/Shell';
import { CHAT_MODES, type ChatContent, type ChatMode, type ConnectHint, streamChat, warmAro } from '@/lib/api';
import { ToolsDialog } from '@/components/ToolServers';
import { RequireAuth, useAuth } from '@/lib/auth';
import { DOCUMENT_ACCEPT, documentBlock, IMAGE_ACCEPT, type ImageAttachment, MAX_CHAT_DOCUMENT_CHARS, MAX_IMAGES, readAttachment, type TextAttachment } from '@/lib/attachments';
import { DocumentChip, PictureChip, ReadingChip, UserBubble } from '@/components/DocumentCards';
import { firebase } from '@/lib/firebase';
import { carriedConversation, eventRepos, handOff, type OpenRepoEvent } from '@/lib/open_repo';
import { setAgain, setPreparation } from '@/lib/practice';
import { setStudioPrefill, studioInfo, type StudioHint, takeStudioPrefill } from '@/lib/studio_hint';
import { parseSteps, settleSteps, stepDuration, THINK_STEP_MIN_MS, upsertStep, type WorkStep } from '@/lib/steps';
import { CorrectDialog, DiscussDialog, DiscussionBar, SuggestionCards, VersionsDialog } from '@/components/Discuss';
import {
  accept, type Approach, approachInfo, type Discussion, fromMap, reject, restore, startDiscussion, stripSuggestions, toMap, toRequest,
  withApproach, withNote,
} from '@/lib/discuss';
import { ArrowRight, AudioLines, Clapperboard, Code2, FolderGit2, Globe, Image as ImageIcon, Link2, MessagesSquare, Paperclip, Presentation, SendHorizontal, ShieldCheck, Sparkles, Square, Telescope, X, Zap } from 'lucide-react';

// Same Firestore layout as the app: conversations/{id} and conversations/{id}/items/{id}.
interface Conversation { id: string; title: string; updatedAt: number }
interface Message { id: string; role: 'user' | 'assistant'; content: string; createdAt: number; streaming?: boolean; error?: boolean; steps?: WorkStep[]; rating?: number | null }

/** A message waiting its turn. */
interface Waiting { text: string; pictures?: ImageAttachment[] }

/** Messages after a picture for which it is still sent along, so ARO can look at it again. */
const PICTURE_TURNS = 5;

function Chat() {
  const { user } = useAuth();
  const router = useRouter();
  const params = useSearchParams();
  const conversationId = params?.get('c') ?? null;
  useEffect(() => { window.dispatchEvent(new Event('aro-address')); }, [conversationId]);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [messages, setMessages] = useState<Message[]>([]);
  const [draft, setDraft] = useState('');
  const [sending, setSending] = useState(false);
  const [status, setStatus] = useState<string | null>(null);
  /** Services the last message named that aren't connected, and the one being connected. */
  const [hints, setHints] = useState<ConnectHint[]>([]);
  // "Open corebridge ai and …": ARO offers to open that repository in ARO Code, carrying this conversation.
  const [openRepo, setOpenRepo] = useState<OpenRepoEvent | null>(null);
  // The Studio made for the newest message, the ones the user closed, and the repository choice for ARO Code.
  const [studio, setStudio] = useState<StudioHint | null>(null);
  const closedStudios = useRef(new Set<string>());
  const [choosingRepo, setChoosingRepo] = useState<StudioHint | null>(null);
  /** Messages sent while ARO was still answering, in order. The next one goes when the answer is finished (`ready`). */
  const [queue, setQueue] = useState<Waiting[]>([]);
  const [ready, setReady] = useState(false);
  const abort = useRef<AbortController | null>(null);
  const [connecting, setConnecting] = useState<string | null>(null);
  const [web, setWeb] = useState(false);
  const [verify, setVerify] = useState(false);
  const [mode, setMode] = useState<ChatMode | ''>('');
  const [talking, setTalking] = useState(false);
  const [openAsset, setOpenAsset] = useState<string | null>(null);
  const [live, setLive] = useState<Message | null>(null);
  /** The message just sent, shown before it is saved (saving a new conversation waits for the server). */
  const [pending, setPending] = useState<Message | null>(null);
  const mic = useRef<MicHandle>(null);
  const bottom = useRef<HTMLDivElement>(null);
  const prompted = useRef(false);
  /** Documents attached to the next message, the one being read, and why one couldn't be attached. */
  const [docs, setDocs] = useState<TextAttachment[]>([]);
  /** Pictures attached to the next message, and the ones sent in this visit by the time of their message. They stay in
   *  this page only and are never saved. */
  const [pics, setPics] = useState<ImageAttachment[]>([]);
  const sentPics = useRef(new Map<number, ImageAttachment[]>());
  const [reading, setReading] = useState<string | null>(null);
  const [attachError, setAttachError] = useState<string | null>(null);
  const picker = useRef<HTMLInputElement>(null);
  /** ARO Discuss: the text being discussed in this chat, and which of its dialogs is open. */
  const [discussion, setDiscussion] = useState<Discussion | null>(null);
  const [discussFrom, setDiscussFrom] = useState<string | null>(null);
  const [showVersions, setShowVersions] = useState(false);
  const [correcting, setCorrecting] = useState(false);

  // Conversation list.
  useEffect(() => {
    if (!user) return;
    const q = query(collection(firebase().db, 'conversations'), where('ownerId', '==', user.uid), orderBy('updatedAt', 'desc'), limit(50));
    return onSnapshot(q, (snap) => setConversations(snap.docs.map((d) => ({ id: d.id, title: (d.data().title as string) || 'New conversation', updatedAt: d.data().updatedAt as number }))),
      () => setConversations([]));
  }, [user]);

  // Messages of the open conversation.
  useEffect(() => {
    if (!conversationId) { setMessages([]); return; }
    const q = query(collection(firebase().db, 'conversations', conversationId, 'items'), orderBy('createdAt', 'asc'), limit(300));
    return onSnapshot(q, (snap) => setMessages(snap.docs.map((d) => ({
      id: d.id, role: d.data().role, content: d.data().content ?? '', createdAt: d.data().createdAt, steps: parseSteps(d.data().steps),
      rating: typeof d.data().rating === 'number' ? d.data().rating : null,
    }))));
  }, [conversationId]);

  // The discussion saved on the open conversation (shared with the app); a new chat starts without one.
  useEffect(() => {
    if (!conversationId) { setDiscussion(null); return; }
    return onSnapshot(doc(firebase().db, 'conversations', conversationId), (snap) => setDiscussion(fromMap(snap.data()?.discussion)), () => {});
  }, [conversationId]);

  /** Keeps a change to the discussion on screen and on the conversation (null ends it). */
  const saveDiscussion = useCallback((d: Discussion | null, cid: string | null = conversationId) => {
    setDiscussion(d);
    if (!cid) return;
    const ref = doc(firebase().db, 'conversations', cid);
    (d ? setDoc(ref, { discussion: toMap(d) }, { merge: true }) : updateDoc(ref, { discussion: deleteField() }))
      .catch(() => setStatus("Couldn't save the discussion. Your changes stay here for now."));
  }, [conversationId]);

  useEffect(() => { bottom.current?.scrollIntoView({ behavior: 'smooth' }); }, [messages, live, pending]);
  // A message that failed to save belongs to the chat it was sent in, not the next one opened.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => { if (!sending) setPending(null); }, [conversationId]);
  // Waiting messages and the Studio button belong to the chat they were written in (a new chat gets its id while sending).
  const chatOpen = useRef(conversationId);
  useEffect(() => {
    if (chatOpen.current === conversationId) return;
    const justSaved = chatOpen.current === null && sending;
    chatOpen.current = conversationId;
    if (justSaved) return;
    setQueue([]);
    setStudio(null);
    closedStudios.current.clear();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conversationId]);
  // Wake ARO's model when the chat opens, so the first answer starts sooner (the user typing wakes it again).
  useEffect(() => { warmAro(); }, []);

  const send = useCallback(async (text: string, opts: { orchestrate?: boolean; discussion?: Discussion | null; pictures?: ImageAttachment[] } = {}) => {
    if (!user || !text.trim() || sending) return;
    const disc = opts.discussion !== undefined ? opts.discussion : discussion;
    setSending(true);
    setStatus(null);
    setHints([]);
    setOpenRepo(null);
    setStudio(null);
    setReady(false);
    const ctl = new AbortController();
    abort.current = ctl;
    let done = false;
    const db = firebase().db;
    const now = Date.now();
    if (opts.pictures?.length) sentPics.current.set(now, opts.pictures);
    // On screen at once, with ARO's answer starting under it; saving happens behind.
    setPending({ id: `pending-${now}`, role: 'user', content: text, createdAt: now });
    setLive({ id: 'live', role: 'assistant', content: '', createdAt: now, streaming: true, steps: [] });
    let cid = conversationId;
    let answer = '';
    try {
      if (!cid) {
        const ref = await addDoc(collection(db, 'conversations'), {
          ownerId: user.uid, projectId: null, title: (disc?.title ?? text.trim().replace(/\s+/g, ' ')).slice(0, 60), pinnedMessageIds: [], createdAt: now, updatedAt: now,
          ...(disc ? { discussion: toMap(disc) } : {}),
        });
        cid = ref.id;
        router.replace(`/chat/?c=${cid}`);
      }
      const withPics = (content: string, at: number): ChatContent => {
        const list = sentPics.current.get(at);
        return list?.length ? [{ type: 'text', text: content }, ...list.map((p) => ({ type: 'image' as const, mimeType: p.mimeType, data: p.data }))] : content;
      };
      const past = messages.filter((m) => !m.error).slice(-30);
      // The last pictures go along for a few more messages ("zoom in on the left").
      const asked = past.filter((m) => m.role === 'user').slice(-PICTURE_TURNS);
      const lastPics = opts.pictures?.length ? undefined : [...asked].reverse().find((m) => sentPics.current.has(m.createdAt))?.createdAt;
      const history = past.map((m) => ({ role: m.role, content: m.role === 'user' && m.createdAt === lastPics ? withPics(m.content, m.createdAt) : m.content }));
      await addDoc(collection(db, 'conversations', cid, 'items'), { role: 'user', content: text, thinking: '', isStreaming: false, createdAt: now });
      setPending(null);
      let model: string | undefined;
      let servedBy: string | undefined;
      let steps: WorkStep[] = [];
      // "Thought for 8s": from the last step (or the send) to the first word of the answer.
      let waitingSince = Date.now();
      try { for await (const ev of streamChat({ signal: ctl.signal, messages: [...history, { role: 'user', content: withPics(text, now) }], conversationId: cid, orchestrate: disc ? false : opts.orchestrate, webSearch: web, verify, mode: mode || undefined, discussion: disc ? toRequest(disc) : undefined })) {
        if (ev.type === 'delta') {
          if (!answer) {
            const ms = Date.now() - waitingSince;
            if (ms >= THINK_STEP_MIN_MS) steps = upsertStep(steps, { id: 'think', kind: 'think', title: `Thought for ${stepDuration(ms)}`, state: 'done', ms });
          }
          answer += ev.text;
          setLive((l) => (l ? { ...l, content: answer, steps } : l));
        } else if (ev.type === 'step') {
          steps = upsertStep(steps, ev.step);
          waitingSince = Date.now();
          setLive((l) => (l ? { ...l, steps } : l));
        } else if (ev.type === 'status') setStatus(ev.text);
        else { model = ev.model; servedBy = ev.servedBy; if (ev.notice) setStatus(ev.notice); if (ev.connect?.length) setHints(ev.connect); if (ev.openRepo) setOpenRepo(ev.openRepo); if (ev.studio && !closedStudios.current.has(ev.studio.studio)) setStudio(ev.studio); }
      } } catch (e) {
        // Stopped by the user: what was written so far is kept as the answer.
        if (!ctl.signal.aborted) throw e;
      }
      if (answer) {
        const saved = settleSteps(steps);
        await addDoc(collection(db, 'conversations', cid, 'items'), {
          role: 'assistant', content: answer, thinking: '', isStreaming: false, createdAt: Date.now(), provider: 'aro', ...(model ? { model } : {}), ...(servedBy ? { servedBy } : {}),
          ...(saved.length ? { steps: saved } : {}),
        });
        // ARO has now read the text (no need to restate its reading) and checked it if Verify asked for that.
        if (disc && (!disc.started || disc.checkPending)) saveDiscussion({ ...disc, started: true, checkPending: false }, cid);
      }
      await updateDoc(doc(db, 'conversations', cid), { updatedAt: Date.now() });
      setLive(null);
      setStatus(null);
      done = !ctl.signal.aborted;
    } catch (e) {
      setLive({ id: 'error', role: 'assistant', content: e instanceof Error ? e.message : String(e), createdAt: Date.now(), error: true });
    } finally {
      setSending(false);
      setReady(done);
    }
  }, [user, sending, conversationId, messages, router, web, verify, mode, discussion, saveDiscussion]);

  const sendNext = () => {
    const [next, ...rest] = queue;
    if (next === undefined || sending) return;
    setQueue(rest);
    void send(next.text, { pictures: next.pictures });
  };
  // Answered: the first waiting message is next. After Stop or an error they keep waiting ("Send next now").
  useEffect(() => {
    if (ready && !sending && queue.length) sendNext();
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ready, sending, queue]);
  /** Sends a message, or lets it wait its turn while ARO is still answering. */
  const sendOrQueue = (text: string, pictures?: ImageAttachment[]) => {
    if (sending) setQueue((q) => [...q, { text, pictures }]);
    else void send(text, { pictures });
  };

  /** This chat's last messages, for the ARO Code chat that opens from here. */
  const carried = () => carriedConversation(messages.filter((m) => !m.error).slice(-8).map((m) => ({ who: m.role === 'user' ? 'User' as const : 'ARO' as const, text: m.content })));
  /** Practises the conversation this chat prepared: the chat goes along, so nothing has to be said again. */
  const practiseLive = (scenario?: string) => {
    setPreparation({ ...(conversationId ? { chatId: conversationId } : {}), ...(scenario ? { scenario } : {}), messages: messages.filter((m) => !m.error && m.content.trim()).slice(-60).map((m) => ({ role: m.role === 'user' ? 'user' as const : 'aro' as const, text: stripSuggestions(m.content).slice(0, 6_000) })) });
    router.push('/practice/');
  };
  /** Opens the Studio with the request in its box; ARO Code asks which repository first. */
  const openStudio = (h: StudioHint) => {
    if (h.studio === 'code') { setChoosingRepo(h); return; }
    if (h.studio === 'practice' && h.session) {
      setAgain({ id: h.session, ...(h.again ? { again: h.again } : {}), ...(conversationId ? { chatId: conversationId } : {}) });
      router.push(`/practice/?id=${h.session}`);
      return;
    }
    if (h.studio === 'practice') { practiseLive(h.scenario); return; }
    setStudioPrefill(h.task);
    router.push(h.visual ? `/vision/?id=${h.visual}` : studioInfo(h).href);
  };

  /** Starts discussing a text: it is pinned to this chat and ARO answers the chosen approach at once. */
  const startDiscuss = (text: string, a: Approach) => {
    const d = startDiscussion(text, a);
    setDiscussFrom(null);
    saveDiscussion(d);
    send(approachInfo(a).starter, { discussion: d });
  };

  /** One tap on an approach chip: switch and ask for it. */
  const changeApproach = (a: Approach) => {
    if (!discussion || sending) return;
    const d = withApproach(discussion, a);
    saveDiscussion(d);
    send(approachInfo(a).starter, { discussion: d });
  };

  const correctReading = (note: string) => {
    if (!discussion) return;
    const d = withNote(discussion, note);
    setCorrecting(false);
    saveDiscussion(d);
    send(`You misread part of my text. What I mean: ${note}`, { discussion: d });
  };

  const endDiscussion = () => {
    if (confirm('End the discussion? Your text and its versions are removed from this chat; the messages stay.')) saveDiscussion(null);
  };

  // A prompt handed over from a Studio page (?prompt=…) is sent once, in a new chat.
  useEffect(() => {
    // Or by ARO Code (?handover=1): the request the user saw there and chose to send.
    const p = params?.get('prompt') ?? (params?.get('handover') && !conversationId && !prompted.current && user ? takeStudioPrefill() : null);
    if (p && !conversationId && !prompted.current && user) {
      prompted.current = true;
      send(p);
    }
  }, [params, conversationId, user, send]);

  /** Adds picked, pasted or dropped files to the next message: pictures, and documents (PDF, Word, Excel, PowerPoint,
   *  text…) within its room for document text. */
  const attach = async (list: FileList | File[]) => {
    setAttachError(null);
    let used = docs.reduce((n, d) => n + d.text.length, 0);
    let count = docs.length;
    let picturesLeft = MAX_IMAGES - pics.length;
    for (const file of Array.from(list)) {
      if (/^image\//.test(file.type)) {
        if (picturesLeft <= 0) { setAttachError(`Attach at most ${MAX_IMAGES} pictures to one message.`); continue; }
        const pic = await readAttachment(file);
        if ('error' in pic) setAttachError(pic.error);
        else if ('image' in pic) { picturesLeft--; setPics((xs) => [...xs, pic.image]); }
        continue;
      }
      if (count >= MAX_DOCUMENTS) { setAttachError(`Attach at most ${MAX_DOCUMENTS} documents to one message.`); break; }
      const room = MAX_CHAT_DOCUMENT_CHARS - used;
      if (room < 2_000) { setAttachError(`This message already carries as much document text as it can. Send it, then attach "${file.name}".`); break; }
      setReading(file.name);
      const got = await readAttachment(file, room);
      setReading(null);
      if ('error' in got) { setAttachError(got.error); continue; }
      if ('image' in got) { if (picturesLeft-- > 0) setPics((xs) => [...xs, got.image]); continue; }
      used += got.file.text.length;
      count++;
      setDocs((xs) => [...xs, got.file]);
    }
  };

  /** Sends what was typed plus the pictures and the attached documents, each as a "document" block the app shows as a card. */
  const submit = () => {
    if (reading || (!draft.trim() && !docs.length && !pics.length)) return;
    const typed = draft.trim();
    const parts = [
      typed || (docs.length === 1 ? "I've attached a document." : docs.length ? `I've attached ${docs.length} documents.`
        : pics.length > 1 ? 'What do these pictures show?' : 'What does this picture show?'),
      ...docs.map(documentBlock),
    ].filter(Boolean);
    mic.current?.stop();
    setDraft('');
    setDocs([]);
    setPics([]);
    setAttachError(null);
    sendOrQueue(parts.join('\n\n'), pics.length ? pics : undefined);
  };

  const answerInChat = (index: number) => {
    const question = [...messages.slice(0, index)].reverse().find((m) => m.role === 'user');
    if (question) send(question.content, { orchestrate: false, pictures: sentPics.current.get(question.createdAt) });
  };

  const name = (user?.displayName || user?.email?.split('@')[0] || 'there').split(' ')[0];
  const saved = pending && messages.some((m) => m.role === 'user' && m.createdAt === pending.createdAt);
  const shown = [...messages, ...(pending && !saved ? [pending] : []), ...(live ? [live] : [])];

  /** 👍 / 👎 on a saved answer, stored on the message like in the app (tap again to clear). */
  const rate = (m: Message, rating: number | null) => {
    if (!conversationId || m.id === 'live' || m.id === 'error') return;
    setMessages((xs) => xs.map((x) => (x.id === m.id ? { ...x, rating } : x)));
    updateDoc(doc(firebase().db, 'conversations', conversationId, 'items', m.id), { rating, ratedAt: Date.now() }).catch(() => setStatus("Couldn't save your rating."));
  };

  return (
    <div className="flex h-[calc(100dvh-57px-var(--bar,0px))] lg:h-dvh">
      <aside className="hidden w-64 shrink-0 flex-col border-r border-border/60 xl:flex">
        <div className="p-3"><Link href="/chat/" className="btn-ghost w-full">＋ New chat</Link></div>
        <div className="flex-1 overflow-y-auto px-2 pb-3">
          {conversations.map((c) => (
            <Link key={c.id} href={`/chat/?c=${c.id}`} className={`block truncate rounded-lg px-3 py-2 text-sm ${c.id === conversationId ? 'bg-raised text-text-primary' : 'text-text-secondary hover:bg-raised'}`}>{c.title}</Link>
          ))}
        </div>
      </aside>
      <section className="flex min-w-0 flex-1 flex-col">
        <div className="flex items-center gap-3 px-4 py-2 text-sm">
          <span className="glass rounded-full px-3 py-1"><Zap size={14} aria-hidden className="mr-1 inline -mt-0.5 text-accent-text" />ARO (Auto)</span>
          <span className="hidden text-text-muted md:inline">Intelligent mode: chooses the best ARO capability for your task</span>
          <Link href="/chat/" className="ml-auto btn-ghost py-1">＋ New Chat</Link>
        </div>
        <div className="flex-1 overflow-y-auto px-4 py-6">
          <div className="mx-auto max-w-3xl space-y-5">
            {shown.length === 0 && (
              <div className="mx-auto max-w-xl pb-6 pt-[14vh] text-center lg:pt-[20vh]">
                <h1 className="text-4xl font-bold">Hi {name}</h1>
                <p className="mt-2 text-text-secondary">What would you like to create today?</p>
                <div className="mt-8 grid grid-cols-2 gap-2.5 text-left">
                  {STARTS.map(({ href, label, icon: Icon }) => (
                    <Link key={href} href={href} className="glass flex min-h-[52px] items-center gap-3 rounded-[20px] px-4 py-3 text-sm font-semibold transition hover:brightness-110">
                      <Icon size={19} aria-hidden className="shrink-0 text-accent-text" />{label}
                    </Link>
                  ))}
                </div>
              </div>
            )}
            {shown.map((m, i) => (
              m.role === 'user' ? (
                <UserBubble key={m.id} content={m.content} pictures={sentPics.current.get(m.createdAt)} />
              ) : (
                <div key={m.id} className="flex gap-3">
                  <Sparkles size={18} aria-hidden className="mt-1 shrink-0 text-accent-text" />
                  <div className={`min-w-0 flex-1 ${m.error ? 'text-error' : ''}`}>
                    <div className="mb-1 text-xs text-text-muted">ARO AI</div>
                    {!m.error && <WorkSteps steps={m.steps ?? []} working={!!m.streaming} waiting={!m.content} startedAt={m.createdAt} />}
                    {m.content ? <Markdown text={m.error ? m.content : stripSuggestions(m.content)} onOpenAsset={setOpenAsset} onAnswerInChat={() => answerInChat(i)} onSend={sendOrQueue} /> : !m.streaming && <span className="text-text-muted">{status ?? 'Thinking…'}</span>}
                    {m.content && !m.streaming && !m.error && (
                      <SuggestionCards answer={m.content} discussion={discussion}
                        onAccept={(s) => discussion && saveDiscussion(accept(discussion, s))} onReject={(s) => discussion && saveDiscussion(reject(discussion, s))} />
                    )}
                    {m.content && !m.streaming && !m.error && (
                      <AnswerActions text={stripSuggestions(m.content)} rating={m.rating} onRate={m.id === 'live' ? undefined : (r) => rate(m, r)}
                        onDiscuss={() => setDiscussFrom(stripSuggestions(m.content))} />
                    )}
                  </div>
                </div>
              )
            ))}
            {status && live?.content && !live.steps?.some((s) => s.state === 'running') && <p className="text-xs text-text-muted">{status}</p>}
            {hints.length > 0 && !sending && (
              <div className="ml-8 flex flex-wrap gap-2">
                {hints.map((h) => (
                  <button key={h.catalog} className="btn-primary inline-flex items-center gap-2 text-sm" onClick={() => setConnecting(h.catalog)}>
                    <Link2 size={16} aria-hidden />Connect {h.label}
                  </button>
                ))}
              </div>
            )}
            {openRepo && !sending && (
              <div className="ml-8 flex flex-wrap gap-2">
                {eventRepos(openRepo).map((r) => (
                  <button key={`${r.provider ?? 'github'}:${r.owner}/${r.name}`} className="btn-primary inline-flex items-center gap-2 text-sm"
                    onClick={() => router.push(handOff({
                      repo: r, task: openRepo.task ?? '', carriedFrom: 'chat',
                      carried: carried(),
                    }))}>
                    <FolderGit2 size={16} aria-hidden />Open {r.owner}/{r.name} in ARO Code
                  </button>
                ))}
              </div>
            )}
            {studio && !sending && (
              <div data-testid="studio-card" className="ml-8 flex items-start gap-3 rounded-card border border-accent/50 bg-surface p-4">
                <div className="min-w-0 flex-1">
                  <div className="font-semibold">{studioInfo(studio).name}</div>
                  <p className="mb-3 text-sm text-text-secondary">{studioInfo(studio).line}</p>
                  <button className="btn-primary inline-flex items-center gap-2 text-sm" onClick={() => openStudio(studio)}><ArrowRight size={16} aria-hidden />{studio.label}</button>
                </div>
                <button className="p-1 text-text-muted hover:text-text-primary" aria-label="Not now" title="Not now" onClick={() => { closedStudios.current.add(studio.studio); setStudio(null); }}><X size={16} aria-hidden /></button>
              </div>
            )}
            {choosingRepo && (
              <RepoDialog current={null} onClose={() => setChoosingRepo(null)} onPick={(r) => {
                const task = choosingRepo.task ?? '';
                setChoosingRepo(null);
                if (r) { router.push(handOff({ repo: r, task, carriedFrom: 'chat', carried: carried() })); return; }
                setStudioPrefill(task);
                router.push('/code-studio/?chat=new');
              }} />
            )}
            {connecting && <ToolsDialog startWith={connecting} onClose={() => setConnecting(null)} />}
            <div ref={bottom} />
          </div>
        </div>
        <form className="p-3" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          {discussion && (
            <DiscussionBar discussion={discussion} busy={sending} onApproach={changeApproach} onOpen={() => setShowVersions(true)}
              onCorrect={() => setCorrecting(true)} onEnd={endDiscussion} />
          )}
          <MessageQueue messages={queue.map((q) => (q.pictures?.length ? `${q.text} · ${q.pictures.length === 1 ? '1 picture' : `${q.pictures.length} pictures`}` : q.text))} onRemove={(i) => setQueue((q) => q.filter((_, j) => j !== i))} onSendNext={sending ? undefined : sendNext} />
          {(docs.length > 0 || pics.length > 0 || reading || attachError) && (
            <div className="mx-auto mb-2 flex max-w-3xl flex-wrap gap-2" data-testid="attached-documents">
              {pics.map((p, i) => <PictureChip key={`p${i}`} image={p} onRemove={() => setPics((xs) => xs.filter((_, j) => j !== i))} />)}
              {docs.map((d, i) => <DocumentChip key={`${d.name}-${i}`} doc={d} onRemove={() => setDocs((xs) => xs.filter((_, j) => j !== i))} />)}
              {reading && <ReadingChip name={reading} />}
              {attachError && <p className="w-full text-xs text-error" role="alert">{attachError}</p>}
            </div>
          )}
          <div className="glass mx-auto flex max-w-3xl flex-wrap items-end gap-1.5 rounded-[28px] p-2 sm:flex-nowrap sm:gap-2">
            <input ref={picker} type="file" multiple hidden accept={`${IMAGE_ACCEPT},${DOCUMENT_ACCEPT}`} data-testid="document-input"
              onChange={(e) => { if (e.target.files) void attach(e.target.files); e.target.value = ''; }} />
            <button type="button" className="btn-ghost h-11 w-11 shrink-0 p-0" aria-label="Attach pictures or documents" title="Attach pictures or documents (PDF, Word, Excel, PowerPoint, text and more)"
              onClick={() => picker.current?.click()}><Paperclip size={18} aria-hidden className="mx-auto" /></button>
            <textarea dir="auto" className="order-first max-h-48 min-h-[44px] basis-full resize-none rounded-[22px] bg-transparent px-3 py-2 outline-none sm:order-none sm:flex-1 sm:basis-auto" placeholder={sending ? 'Send more, ARO takes it next…' : 'Message ARO AI…'} rows={1} value={draft}
              onChange={(e) => { if (!draft && e.target.value) warmAro(); setDraft(e.target.value); }}
              onPaste={(e) => { const files = Array.from(e.clipboardData.files); if (files.length) { e.preventDefault(); void attach(files); } }}
              onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); submit(); } }} />
            <span className="flex-1 sm:hidden" />
            <MicButton ref={mic} value={draft} onChange={setDraft} />
            {!sending && !draft.trim() && <button type="button" className="btn-ghost h-11 w-11 shrink-0 p-0" aria-label="Talk with ARO Live" title="Talk with ARO Live: voice and video" onClick={() => { mic.current?.stop(); setTalking(true); }}><AudioLines size={18} aria-hidden className="mx-auto" /></button>}
            {sending && <button type="button" className="btn-ghost h-11 w-11 shrink-0 p-0" onClick={() => abort.current?.abort()} aria-label="Stop" title="Stop"><Square size={16} aria-hidden className="mx-auto" /></button>}
            <button className="btn-primary h-11 w-11 p-0" disabled={!!reading || (!draft.trim() && !docs.length && !pics.length)} aria-label={sending ? 'Send when ARO finishes' : 'Send'}><SendHorizontal size={18} aria-hidden className="mx-auto" /></button>
          </div>
          <div className="mx-auto mt-2 flex max-w-3xl gap-2 overflow-x-auto text-xs [scrollbar-width:none] [&>*]:shrink-0 [&>*]:whitespace-nowrap">
            <button type="button" onClick={() => setWeb(!web)} className={`rounded-full border px-3 py-1 ${web ? 'border-accent bg-accent/10 text-text-primary' : 'border-border text-text-muted'}`}><Globe size={14} aria-hidden className="mr-1 inline -mt-0.5" />Web</button>
            <button type="button" onClick={() => setDiscussFrom('')} title="Paste or import your own text and talk it through with ARO"
              className="rounded-full border border-border px-3 py-1 text-text-muted hover:text-text-primary"><MessagesSquare size={14} aria-hidden className="mr-1 inline -mt-0.5" />Discuss a text</button>
            {messages.length >= 2 && !sending && <button type="button" onClick={() => practiseLive()} title="Practise the conversation you prepared here, live by voice"
              className="rounded-full border border-border px-3 py-1 text-text-muted hover:text-text-primary"><Presentation size={14} aria-hidden className="mr-1 inline -mt-0.5" />Practise live</button>}
            <button type="button" onClick={() => setVerify(!verify)} className={`rounded-full border px-3 py-1 ${verify ? 'border-accent bg-accent/10 text-text-primary' : 'border-border text-text-muted'}`}><ShieldCheck size={14} aria-hidden className="mr-1 inline -mt-0.5" />Verify</button>
            <select
              aria-label="How ARO answers"
              value={mode}
              onChange={(e) => setMode(e.target.value as ChatMode | '')}
              title={CHAT_MODES.find((m) => m.id === mode)?.hint ?? 'ARO decides how much to say'}
              className={`rounded-full border bg-transparent px-3 py-1 ${mode ? 'border-accent bg-accent/10 text-text-primary' : 'border-border text-text-muted'}`}
            >
              <option value="">Mode: Normal</option>
              {CHAT_MODES.map((m) => <option key={m.id} value={m.id}>{m.label}</option>)}
            </select>
          </div>
        </form>
      </section>
      {talking && <LiveScreen onClose={(id) => { setTalking(false); if (id) router.push(`/vision/?id=${id}`); }} />}
      {openAsset && <AssetDialog assetId={openAsset} onClose={() => setOpenAsset(null)} />}
      {discussFrom !== null && <DiscussDialog initialText={discussFrom} onStart={startDiscuss} onClose={() => setDiscussFrom(null)} />}
      {showVersions && discussion && (
        <VersionsDialog discussion={discussion} onClose={() => setShowVersions(false)} onRestore={(i) => saveDiscussion(restore(discussion, discussion.versions[i]!))} />
      )}
      {correcting && <CorrectDialog onSend={correctReading} onClose={() => setCorrecting(false)} />}
    </div>
  );
}

/** A few places to begin, for people who know where they want to go; the same as in the app. */
const STARTS = [
  { href: '/image-studio/', label: 'Create a picture', icon: ImageIcon },
  { href: '/video-studio/', label: 'Make a video', icon: Clapperboard },
  { href: '/code-studio/', label: 'Build with code', icon: Code2 },
  { href: '/research-studio/', label: 'Research a topic', icon: Telescope },
];
const MAX_DOCUMENTS = 5;

export default function ChatPage() {
  return <RequireAuth><Shell><Suspense><Chat /></Suspense></Shell></RequireAuth>;
}
