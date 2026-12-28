// The chat as the front desk for jobs that are already running (docs/SEVERAL_JOBS.md): "how is my build going?",
// "tell the shop build to use green", "pause the build". Answered from the database in a moment, without a model, while
// the jobs go on. Everything else is a normal message. Only clear sentences count; a guess never changes someone's job.

import { type PlainState, plainState } from '../aro-jobs/proof.ts';
import type { Db } from './db.ts';

const BUILD = 'code.project';
const THING = '(?:jobs?|builds?|background (?:tasks?|work|builds?)|tasks?|videos?|films?|animations?|pictures?|images?|posters?|boards?|chips?|research|3d models?)';
const OWN = "(?:my|the|that|this|those|these|our|all (?:of )?my)";
const LEAD = String.raw`^(?:(?:so|and|ok(?:ay)?|hey|hi|please|now|aro)[, ]+)*`;
const NAME = String.raw`(?:[\w./&'-]+ ){0,5}`;

const STATUS = [
  new RegExp(`${LEAD}(?:how(?:'s| is| are)|is|are|when (?:will|is|are)|how far (?:is|are)) ${OWN} ${NAME}${THING} (?:going|coming (?:along|on)|doing|ready|done|finished|be (?:ready|done|finished))(?: yet| now| so far| today)?[?.! ]*$`, 'i'),
  new RegExp(`${LEAD}what (?:are you (?:working on|building|making|running)|(?:jobs?|builds?|tasks?) (?:are|is) (?:running|open|going|left))(?: right now| now| currently| at the moment| in the background| for me)*[?.! ]*$`, 'i'),
  new RegExp(`${LEAD}(?:(?:show|list|check) (?:me )?|(?:(?:what(?:'s| is)|show|check) (?:me )?(?:the )?)?(?:status|state|progress) (?:of|on) )${OWN} ${NAME}(?:jobs?|builds?|background (?:tasks?|work|builds?))(?: status| progress)?[?.! ]*$`, 'i'),
  new RegExp(`${LEAD}(?:any (?:news|updates?)|what(?:'s| is) (?:new|happening)) (?:on|with|about|from) ${OWN} ${NAME}${THING}[?.! ]*$`, 'i'),
];
const RUNNING = String.raw`(?:running |background |open )?(?:build|job)`;
// "For my job: write a CV" is about their work, so a bare "job" isn't enough here.
const BUILDING = String.raw`(?:(?:running |background |open )?build|(?:running |background |open )job)`;
const TELL = [
  new RegExp(`${LEAD}(?:tell|ask) ${OWN} ${NAME}${RUNNING}(?: (?:for|on|of) [\\w./-]+)?(?: to|,|:| that) \\S`, 'i'),
  new RegExp(`${LEAD}(?:in|for|on) ${OWN} ${NAME}${BUILDING}(?: (?:for|on|of) [\\w./-]+)?[,:] \\S`, 'i'),
  new RegExp(`${LEAD}add (?:this|that|it )?(?:to )${OWN} ${NAME}${BUILDING}(?: (?:for|on|of) [\\w./-]+)?[,:] \\S`, 'i'),
];
const ONE = (verb: string) => new RegExp(`${LEAD}(?:${verb}) ${OWN} ${NAME}${RUNNING}(?: (?:for|on|of) [\\w./-]+)?(?: for now| please| now)*[.! ]*$`, 'i');
const PAUSE = ONE('pause|hold|put on hold');
const RESUME = ONE('resume|unpause|continue|carry on with|go on with');
const STOP = ONE('stop|cancel|end|kill');

export type DeskRequest = 'status' | 'tell' | 'pause' | 'resume' | 'stop';

/** What a message asks of the running jobs, or null when it is about something else. */
export function deskRequest(said: string): DeskRequest | null {
  const text = said.trim().replace(/[’‘]/g, "'").replace(/\s+/g, ' ');
  if (text.length > 4000) return null;
  // A long message is work, not a question about work; a change may be long.
  if (text.length <= 160 && STATUS.some((r) => r.test(text))) return 'status';
  if (text.length <= 160 && PAUSE.test(text)) return 'pause';
  if (text.length <= 160 && RESUME.test(text)) return 'resume';
  if (text.length <= 160 && STOP.test(text)) return 'stop';
  return TELL.some((r) => r.test(text)) ? 'tell' : null;
}

interface Job {
  id: string;
  engine: string;
  title: string;
  state: string;
  stage?: string | null;
  error_message?: string | null;
  completed_at?: string | null;
  output?: Record<string, any> | null;
}

const WORDS: Record<PlainState, string> = {
  working: 'Working', needs_you: 'Needs you', waiting: 'Waiting its turn', paused: 'Paused', ready: 'Ready to check', done: 'Done', failed: 'Not finished', stopped: 'Stopped',
};
const OPEN = new Set<PlainState>(['working', 'needs_you', 'waiting', 'paused']);
/** Short enough to say: "Build a page for my shop (acme/app)". */
const nameOf = (j: Job): string => {
  const title = j.title.replace(/[*_`[\]]/g, '').trim();
  const [repo, ...rest] = title.split(' · ');
  const what = rest.join(' · ') || title;
  return `${what.length > 70 ? `${what.slice(0, 69).replace(/\s+\S*$/, '')}…` : what}${rest.length ? ` (${repo})` : ''}`;
};

/** One job in one or two short lines: what is true now, and what isn't finished. */
export function jobLine(j: Job): string {
  const state = plainState(j);
  const o = j.output ?? {};
  const steps: { title: string; status: string }[] = Array.isArray(o.plan?.steps) ? o.plan.steps : [];
  const done = steps.filter((s) => s.status === 'done' || s.status === 'skipped').length;
  const parts = [
    state === 'needs_you' ? String(o.waiting?.text ?? 'It waits for your answer.') : '',
    state === 'failed' ? String(j.error_message ?? '') : '',
    OPEN.has(state) && steps.length ? `${done} of ${steps.length} steps done.` : '',
    state === 'working' && j.stage ? `${String(j.stage).replace(/[.]$/, '')}.` : '',
    state === 'ready' ? 'Look at the pictures and the report, then merge it yourself.' : '',
    Array.isArray(o.pictures) && o.pictures.length ? `${o.pictures.length} picture${o.pictures.length === 1 ? '' : 's'} of the real product.` : '',
    typeof o.no_picture === 'string' ? o.no_picture : '',
  ].filter(Boolean);
  return `- **${nameOf(j)}**: ${WORDS[state]}. ${parts.join(' ')}`.trim();
}

/** The open builds a sentence can mean: the ones it names, or all of them. */
function meant(said: string, builds: Job[]): Job[] {
  if (builds.length < 2) return builds;
  const words = new Set(said.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
  const score = (j: Job) => [...new Set(j.title.toLowerCase().match(/[a-z0-9]{3,}/g) ?? [])].filter((w) => words.has(w) && !/^(the|and|for|build|job|with|add|page|app)$/.test(w)).length;
  const best = Math.max(...builds.map(score));
  return best > 0 ? builds.filter((j) => score(j) === best) : builds;
}

/**
 * Answers a message about running jobs, or returns null for the normal chat. `exact` is what the owner typed: a change
 * goes to the job in those words, never retold.
 */
export async function askDesk(db: Db, user: string, said: string, exact: string, now = Date.now()): Promise<string | null> {
  const want = deskRequest(said);
  if (!want) return null;
  const jobs = await db.rpc<Job[]>('aro_job_list', { p_user: user, p_filter: { limit: 20 } }).catch(() => null);
  if (!Array.isArray(jobs)) return null;
  const open = jobs.filter((j) => OPEN.has(plainState(j)));

  if (want === 'status') {
    const recent = jobs.filter((j) => !open.includes(j) && now - Date.parse(j.completed_at ?? '') < 24 * 3600_000).slice(0, open.length ? 2 : 3);
    if (!open.length && !recent.length) return null;
    return [
      open.length ? `${open.length === 1 ? 'One job is' : `${open.length} jobs are`} open:` : 'Nothing is running right now. The last ones:',
      '', ...open.slice(0, 8).map(jobLine), ...(recent.length && open.length ? ['', 'Ended in the last day:', ''] : []), ...recent.map(jobLine),
      ...(open.some((j) => plainState(j) === 'needs_you') ? ['', 'Open the one that needs you to answer it.'] : []),
    ].join('\n');
  }

  const builds = open.filter((j) => j.engine === BUILD);
  if (!builds.length) return want === 'tell' && /^\W*(?:please )?(?:tell|ask) \S+ (?:running |background )?build\b/i.test(said) ? 'No build of yours is running right now. Open the repository in ARO Code and press Build in background to start one.' : null;
  const found = meant(said, want === 'resume' ? builds.filter((j) => plainState(j) === 'paused') : builds);
  if (!found.length) return 'No build of yours is paused.';
  if (found.length > 1) return `Which one do you mean?\n\n${found.map((j) => `- ${nameOf(j)}`).join('\n')}\n\nSay it again with its name.`;
  const job = found[0]!;
  if (want === 'stop') return `Stopping ends **${nameOf(job)}** for good (what it pushed stays). Press Stop on the build to do that, or say "pause the build" to hold it for now.`;
  if (want === 'resume') {
    const out = await db.rpc<{ error?: string }>('aro_job_reply', { p_user: user, p_job: job.id, p_reply: { approve: true } }).catch(() => ({ error: 'That did not work just now. Try again in a moment.' }));
    return out?.error ?? `**${nameOf(job)}** goes on from where it stopped.`;
  }
  const out = await db.rpc<{ error?: string }>('aro_job_note_add', { p_user: user, p_job: job.id, p_body: want === 'pause' ? 'Pause' : exact.trim(), p_kind: want === 'pause' ? 'pause' : 'note' })
    .catch(() => ({ error: 'I could not reach that build just now. Try again in a moment.' }));
  if (out?.error) return out.error;
  return want === 'pause'
    ? `**${nameOf(job)}** pauses as soon as its current step is saved (two minutes at most). Say "continue the build" when it should go on.`
    : `Passed on to **${nameOf(job)}**, in your exact words. It reads them within about two minutes and fits them into its plan. Nothing else stops.`;
}
