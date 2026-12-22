// The website in Nigerian Pidgin (docs/PIDGIN.md). The screens keep their English texts; when the user chose Pidgin, what is
// on the page is looked up in one list, shared with the app (pcm.json; scripts/build_pidgin.py writes the app's copy).

let words: Record<string, string> = {};
/** Texts with changing parts ("Delete {}?"), by the letters they start with. */
let patterns = new Map<string, [RegExp, string][]>();
let known = new Map<string, string>();
let on = false;

const start = (s: string) => (s.length < 3 || s.slice(0, 3).includes('{') ? '' : s.slice(0, 3));

/** `text` in the page's language. What has no translation yet stays in English. */
export const tr = (text: string): string => (on ? inPidgin(text) : text);

/** The browser's own small windows, in the page's language. */
export const alert = (text: string): void => window.alert(tr(text));
export const confirm = (text: string): boolean => window.confirm(tr(text));
export const prompt = (text: string, value?: string): string | null => window.prompt(tr(text), value);

export function setWords(list: Record<string, string>): void {
  words = list;
  known = new Map();
  patterns = new Map();
  for (const [english, pidgin] of Object.entries(list)) {
    if (!english.includes('{}')) continue;
    const pattern = new RegExp(`^${english.split('{}').map((s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('(.*?)')}$`, 's');
    patterns.set(start(english), [...(patterns.get(start(english)) ?? []), [pattern, pidgin]]);
  }
}

export function inPidgin(text: string): string {
  const whole = words[text];
  if (whole !== undefined) return whole;
  // Long texts are the user's or ARO's own words.
  if (text.length > 900 || !/[A-Za-z]{2}/.test(text)) return text;
  let out = known.get(text);
  if (out === undefined) {
    if (known.size > 3_000) known.clear();
    known.set(text, out = look(text));
  }
  return out;
}

function look(text: string): string {
  // Text in a page may be broken over lines.
  const plain = text.replace(/\s+/g, ' ').trim();
  if (plain !== text) {
    const found = inPidgin(plain);
    return found === plain ? text : `${/^\s/.test(text) ? ' ' : ''}${found}${/\s$/.test(text) ? ' ' : ''}`;
  }
  for (const [pattern, say] of [...(patterns.get(start(text)) ?? []), ...(patterns.get('') ?? [])]) {
    const m = pattern.exec(text);
    if (!m) continue;
    let i = 0;
    return say.replace(/\{(\d?)\}/g, (_, n: string) => { const part = m[n ? Number(n) : ++i] ?? ''; return words[part] ?? part; });
  }
  return text.includes(' · ') ? text.split(' · ').map(inPidgin).join(' · ') : text;
}

/** The user's and ARO's own words, code and names are never changed. */
const OWN = 'pre, code, textarea, script, style, [contenteditable="true"], .prose-aro, .whitespace-pre-wrap, .monaco-editor';
const ATTRIBUTES = ['aria-label', 'title', 'placeholder', 'alt'];
const ours = (el: Element | null): boolean => {
  const near = el?.closest(`${OWN}, [translate]`);
  return !near || near.getAttribute('translate') === 'yes';
};

/** Keeps the page in Pidgin until the returned function is called; then the English is back. */
export function translatePage(list: Record<string, string>): () => void {
  setWords(list);
  on = true;
  const texts = new Map<Text, { was: string; now: string }>();
  const attributes = new Map<Element, Record<string, { was: string; now: string }>>();

  /** One element's own text. React writes "Delete ", "3", " chats" as separate pieces, so they are read together. */
  const line = (el: Element) => {
    if (!ours(el)) return;
    let run: Text[] = [];
    const flush = () => {
      if (!run.length) return;
      const was = run.map((t) => { const k = texts.get(t); return k && k.now === t.data ? k.was : t.data; });
      const whole = was.join(''), said = inPidgin(whole);
      const now = was.length > 1 && said !== whole ? [said, ...was.slice(1).map(() => '')] : was.map(inPidgin);
      run.forEach((t, i) => {
        if (now[i] === was[i] && t.data === was[i]) { texts.delete(t); return; }
        texts.set(t, { was: was[i]!, now: now[i]! });
        if (t.data !== now[i]) t.data = now[i]!;
      });
      run = [];
    };
    for (const n of Array.from(el.childNodes)) {
      if (n.nodeType === Node.TEXT_NODE) run.push(n as Text);
      else if (n.nodeType === Node.ELEMENT_NODE) flush();
    }
    flush();
  };
  const labels = (el: Element) => {
    for (const name of ATTRIBUTES) {
      const has = el.getAttribute(name);
      if (!has) continue;
      const k = attributes.get(el)?.[name];
      if (k?.now === has) continue;
      const now = inPidgin(has);
      if (now === has || !(ours(el) || (el.tagName === 'TEXTAREA' && ours(el.parentElement)))) continue;
      attributes.set(el, { ...attributes.get(el), [name]: { was: has, now } });
      el.setAttribute(name, now);
    }
  };
  const all = (root: Element) => { for (const el of [root, ...Array.from(root.querySelectorAll('*'))]) { line(el); labels(el); } };

  const watch = new MutationObserver((changes) => {
    const lines = new Set<Element>();
    for (const c of changes) {
      if (c.type === 'attributes') labels(c.target as Element);
      else if (c.type === 'characterData') { if (c.target.parentElement) lines.add(c.target.parentElement); }
      else {
        lines.add(c.target as Element);
        c.addedNodes.forEach((n) => { if (n.nodeType === Node.ELEMENT_NODE && n.isConnected) all(n as Element); });
      }
    }
    lines.forEach((el) => { if (el.isConnected) line(el); });
    if (texts.size > 5_000) texts.forEach((_, t) => { if (!t.isConnected) texts.delete(t); });
  });
  all(document.body);
  watch.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: ATTRIBUTES });
  document.documentElement.lang = 'pcm';

  return () => {
    watch.disconnect();
    on = false;
    texts.forEach((k, t) => { if (t.data === k.now) t.data = k.was; });
    attributes.forEach((ks, el) => { for (const [name, k] of Object.entries(ks)) if (el.getAttribute(name) === k.now) el.setAttribute(name, k.was); });
    document.documentElement.lang = 'en';
  };
}
