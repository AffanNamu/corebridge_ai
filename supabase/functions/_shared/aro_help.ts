// Built-in product knowledge: when someone asks ARO about itself or the ARO AI
// app ("how do I upgrade?", "what is Docs only?", "how many messages do I have
// left?", "who made you?"), the matching help articles — plus live plan data
// for plan questions — are put in the system prompt, so ARO answers from
// verified facts instead of guessing.
//
// Plans, prices, daily limits and today's usage come from the database
// (aro_user_overview), never from this file. Everything here must match what
// the app actually does; update it with the app.

export interface HelpArticle {
  id: string;
  title: string;
  /** The article applies when any of these matches the user's message. */
  triggers: RegExp[];
  body: string;
}

export const HELP_ARTICLES: HelpArticle[] = [
  {
    id: 'identity',
    title: 'What ARO is',
    triggers: [
      /\bwho (made|built|created|developed|trained|owns|designed) you\b/i,
      /\b(what|who) are you\b/i,
      /\bare you (chat ?gpt|gpt|openai|claude|gemini|qwen|llama|deepseek|human|a bot|an ai)\b/i,
      /\b(what|which) (model|version|ai) (are you|is this)\b/i,
      /\baro (group|1\.5|2\.0|ai)\b/i,
      /\bwhat (is|does) aro\b/i,
    ],
    body: [
      'ARO is the AI assistant in the ARO AI app, developed by ARO Group. The current generation is ARO 1.5.',
      'ARO 1.5 has capabilities rather than separate products: general (ARO 1.5), Code, Research and Translate. Code, Research and Translate are in preview.',
      'Pictures: users can attach pictures (PNG, JPEG, WebP or GIF, up to 4 a message) in chat, ARO Code and Workspace with any model. A model that sees gets the picture; for one that does not, ARO Vision (preview) looks first and the model answers from its report. Small or blurred details can be missed.',
      'Planned capabilities that are NOT available yet: Voice (speech) and Creative (media generation). Do not claim ARO can do these today.',
      'Right now ARO 1.5 · Code and ARO 1.5 · Translate run on the ARO 1.5 model with specialised instructions; dedicated versions are still being trained.',
      'In chat, users can also pick their own Claude, ChatGPT, Gemini or Qwen keys (see API providers); those answers come from that provider, not from ARO.',
    ].join('\n'),
  },
  {
    id: 'plans',
    title: 'Plans, limits and upgrading',
    triggers: [
      /\b(upgrade (to (pro|premium)|my (plan|account|aro))|downgrade (my )?plan|(aro|my) subscription|subscribe to (pro|premium|aro)|pro plan|premium plan|free plan|my plan|which plan|aro plans?|plans? (on|in|for) (aro|this app|the app))\b/i,
      /\b(price|cost|how much|pay for)\b.*\b(pro|premium|plan|aro|subscription|upgrade)\b/i,
      /\b(daily limit|my limits?|limit (reached|exceeded)|(requests?|messages?) (left|remaining)|how many (messages|requests|chats) (do i have|can i send|are left)|run out of (messages|requests)|buy credits|aro credits)\b/i,
      /\b(isn'?t|not) included in (my|your|the) (plan|free)\b/i,
    ],
    body: [
      'Plans are Free, Pro and Premium (prices and daily limits are in the live plan data below; use those exact numbers).',
      'Each ARO capability has its own daily request limit per plan; limits reset every day. There are also per-minute and per-hour limits.',
      'On Auto, if a capability is not in the user\'s plan, ARO 1.5\'s general capability answers instead and the app says why. Choosing such a capability directly shows an upgrade message.',
      'Upgrading: in-app payments are coming soon. To upgrade now, the user contacts the ARO AI team, and the plan is applied to their account right away. Plans and limits are shown in the menu under "Models & Plan".',
    ].join('\n'),
  },
  {
    id: 'chat',
    title: 'Chat features',
    triggers: [
      /\b(thinking (mode|toggle|button)|what does thinking do)\b/i,
      /\b(verify (toggle|button|mode)|aro verified|what does verify do|fact.?check (mode|toggle))\b/i,
      /\b(web (toggle|button|mode)|turn on web)\b/i,
      /\bhow (do|can) i (attach|upload|send) (an? )?(image|photo|picture|file)\b/i,
      /\b(voice (input|typing|button)|microphone|mic button|dictat(e|ion))\b/i,
      /\b(model picker|choose (a|the) model|switch (the )?model|what is auto( mode)?|aro 1\.5 \(auto\))\b/i,
      /\b(regenerate (an |the )?answer|thumbs (up|down))\b/i,
    ],
    body: [
      'Model picker (chat bar): "ARO 1.5 (Auto)" sends each message to the best-suited capability (coding questions to Code, translation to Translate, maths and science to Research); users can also choose a capability or their own provider.',
      'Thinking: on models that support it, shows the model\'s reasoning before the answer.',
      'Web: searches the internet and answers from what it finds, listing the sources.',
      'Docs only: answers only from the user\'s Knowledge Base documents, with citations like [K1]; if the documents don\'t cover the question, ARO says so instead of guessing.',
      'Verify (ARO Verified): after the answer, ARO checks its key facts against web sources (and the user\'s documents), marks each ✓ supported, ✗ contradicted or ? unclear with the source, and shows a confidence level (High, Medium or Low) calculated from those checks.',
      'The + button attaches an image or a plain-text file. The microphone turns speech into text in the message box.',
      'Under each answer: copy, regenerate, and 👍/👎 feedback.',
      'Arithmetic and dates are computed exactly before ARO answers. Very long chats are summarised automatically so they keep working.',
    ].join('\n'),
  },
  {
    id: 'knowledge',
    title: 'Knowledge Base',
    triggers: [
      /\bknowledge ?base\b/i,
      /\bdocs? only\b/i,
    ],
    body: [
      'Knowledge Base (menu → Knowledge Base): add files with "Add file" or paste text. Supported: PDF with selectable text (not scans), Word .docx, text, Markdown, CSV, JSON and code files, up to 10 MB each.',
      'ARO searches these documents for every chat message and cites what it uses, like [K1], with a "From your documents" list. Turn on "Docs only" in the chat bar to answer only from them.',
      'Documents are private to the user; delete one from the list at any time.',
    ].join('\n'),
  },
  {
    id: 'memory',
    title: 'Memory',
    triggers: [
      /\b((aro'?s|your|the app'?s) memory|memory (feature|setting)|turn (on|off) memory|(enable|disable) memory)\b/i,
      /\b(what do you remember about me|do you remember me|forget everything (about me|you know))\b/i,
    ],
    body: [
      'Memory is OFF by default. Turn it on in Settings → Memory ("Let ARO remember things about me").',
      'When on, say "remember that …" or "from now on …" to save something, and "forget …" to remove it. ARO also keeps short notes from what the user says about themselves (name, work, language, how they like answers).',
      'Health, religion, politics, money and ID details are not saved automatically. Settings → Memory lists every entry, with delete and delete-all. Memories are private to the user.',
    ].join('\n'),
  },
  {
    id: 'agent',
    title: 'Coding agent (Code)',
    triggers: [
      /\b(coding agent|code screen|connect (to )?github|github token|repo(sitory)? agent)\b/i,
      /\bcan (you|aro) (work on|edit|fix|push to|commit to|open a pull request (on|in|for)) my (repo|repository|github)\b/i,
    ],
    body: [
      'Code (menu → Code): ARO works directly in the user\'s GitHub repositories — it reads the code, makes the change and pushes it.',
      'Connect GitHub with a fine-grained token: Repository access = the repos ARO may work on; Permissions = Contents: Read and write, Pull requests: Read and write (optional: Actions: Read, to see CI results). Paste the github_pat_… token in the app.',
      'Pick a repository and describe the task. By default ARO pushes to its own aro/… branch and opens a pull request; "Push directly" commits to the base branch.',
      'ARO shows a plan before changing anything, a reviewer checks every commit, and it asks for Approve/Decline before opening a pull request, pushing to the base branch, deleting files, touching CI/secret files or changing more than 20 files.',
      'Long tasks pause with a Continue button. Past tasks are under the history icon. The agent uses ARO 1.5 · Code on Pro and Premium, and ARO 1.5\'s general capability on Free.',
    ].join('\n'),
  },
  {
    id: 'privacy',
    title: 'Privacy and data',
    triggers: [
      /\b(privacy|my data|delete my (data|chats|history|account|conversations)|(train|trained|training) on my (chats|data|messages)|do you (store|keep|save|read) my (chats|messages|data)|is my (data|chat) private)\b/i,
      /\bhelp improve aro\b/i,
    ],
    body: [
      'Settings → Data & Privacy → "Help improve ARO": if the user allows it, their ARO 1.5 chats and 👍/👎 feedback may help train future ARO models, with personal details removed first. Chats with Claude, ChatGPT, Gemini or Qwen are never used.',
      '"Clear Conversation History" in the same section permanently deletes all conversations; single chats can be deleted from History.',
      'Knowledge Base documents and memories are private to the user and can be deleted at any time.',
    ].join('\n'),
  },
  {
    id: 'providers',
    title: 'Using your own AI provider keys',
    triggers: [
      /\bapi providers?\b/i,
      /\b(add|use|connect|enter|set) (my )?(own )?(claude|chat ?gpt|openai|gemini|qwen) (api )?key\b/i,
      /\bdefault provider\b/i,
    ],
    body: [
      'Menu → API Providers: add your own Claude, OpenAI (ChatGPT), Gemini or Qwen API key; the app detects which model the key can use, and one provider can be set as the default.',
      'Those chats are billed by that provider on the user\'s key and don\'t count against ARO plan limits.',
    ].join('\n'),
  },
  {
    id: 'screens',
    title: 'Other parts of the app',
    triggers: [
      /\b(prompt library|usage (&|and) stats)\b/i,
      /\bwhere (is|are|can i find) (the )?(projects|artifacts|files|history|settings|prompt library|knowledge base)\b/i,
      /\bwhat can (this app|aro ai|the app) do\b/i,
      /\bhow (do|can) i use (this app|aro ai|the app)\b/i,
    ],
    body: [
      'Menu sections: Home, Chat, Code (GitHub agent), Projects, Artifacts (AI-generated content), Files (upload and organise files), Knowledge Base, Prompt Library (ready-made and saved prompts), History (past conversations), Models & Plan, Settings, API Providers and Usage & Stats.',
      'Usage & Stats is coming soon; the light theme is coming soon (the app is dark-themed today).',
    ].join('\n'),
  },
  {
    id: 'errors',
    title: 'Errors and slow answers',
    triggers: [
      /\b(aro|this app|the app)\b.*\b(error|not working|doesn'?t work|failed|offline|slow|stuck)\b/i,
      /\bwhy (is|does) (aro|the app|this app)\b.*\b(slow|fail|error|take so long)\b/i,
    ],
    body: [
      'The first message after a quiet period can take longer while ARO\'s server starts up; later replies are faster.',
      'A daily-limit message means that capability\'s requests for today are used up; they reset tomorrow, or another capability/plan can be used.',
      'If ARO\'s server is temporarily unavailable, the app says so; trying again shortly usually works. Users on an old app version should install the latest release.',
    ].join('\n'),
  },
];

/** Articles that apply to this message, most-matched first (at most `max`). */
export function matchHelp(text: string, max = 3): HelpArticle[] {
  if (!text.trim() || text.length > 4_000) return [];
  return HELP_ARTICLES
    .map((a) => ({ a, hits: a.triggers.filter((t) => t.test(text)).length }))
    .filter((x) => x.hits > 0)
    .sort((x, y) => y.hits - x.hits)
    .slice(0, max)
    .map((x) => x.a);
}

interface OverviewModel {
  id: string;
  name: string;
  status: string;
  included: boolean;
  used_today: number;
  daily_limit: number | null;
}
interface OverviewPlan {
  id: string;
  name: string;
  price_minor: number;
  currency: string;
  models: Record<string, number | null>;
}
export interface Overview {
  plan?: { id: string; name: string; expires_at: string | null };
  plans?: OverviewPlan[];
  models?: OverviewModel[];
}

export function formatPrice(minor: number, currency: string): string {
  const major = (minor ?? 0) / 100;
  const text = major.toLocaleString('en-US', { maximumFractionDigits: major % 1 ? 2 : 0 });
  return currency === 'NGN' ? `₦${text}` : `${currency} ${text}`;
}

/** Live plan facts for the prompt: the user's plan and usage today, and every plan's price and limits. */
export function planFacts(o: Overview): string {
  const names = new Map((o.models ?? []).map((m) => [m.id, m]));
  const label = (id: string) => {
    const m = names.get(id);
    return `${m?.name ?? id}${m && m.status === 'planned' ? ' (planned, not available yet)' : ''}`;
  };
  const lines: string[] = [];
  if (o.plan) lines.push(`The user's current plan: ${o.plan.name}${o.plan.expires_at ? ` (until ${o.plan.expires_at.slice(0, 10)})` : ''}.`);
  const usage = (o.models ?? []).filter((m) => m.included && m.status !== 'planned');
  if (usage.length) {
    lines.push('Their usage today: ' + usage.map((m) =>
      `${m.name} ${m.used_today} of ${m.daily_limit === null ? 'unlimited' : m.daily_limit}`
    ).join('; ') + '.');
  }
  for (const p of o.plans ?? []) {
    const limits = Object.entries(p.models)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([id, n]) => `${label(id)} ${n === null ? 'unlimited' : `${n}/day`}`)
      .join(', ');
    lines.push(`${p.name} — ${p.price_minor ? `${formatPrice(p.price_minor, p.currency)} per month` : 'free'}: ${limits}.`);
  }
  return lines.join('\n');
}

/** The system-prompt block, or '' when the message isn't about ARO or the app. */
export function helpBlock(articles: HelpArticle[], overview?: Overview | null): string {
  if (!articles.length) return '';
  const live = overview && articles.some((a) => a.id === 'plans') ? planFacts(overview) : '';
  return [
    'Verified facts about ARO AI (this app) for the user\'s question. Answer from these facts and do not invent features, ' +
    'prices, limits or dates. If they don\'t cover something, say you are not sure and point the user to the right place ' +
    'in the app (Settings, Models & Plan) or to the ARO AI team.',
    ...articles.map((a) => `## ${a.title}\n${a.body}`),
    ...(live ? [`## Live plan data (current)\n${live}`] : []),
  ].join('\n\n');
}
