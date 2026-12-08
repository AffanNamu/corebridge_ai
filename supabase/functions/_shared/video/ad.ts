// ARO Video: ads for a user's own business, from however the request is written.
//
// Business owners rarely write a brief. They write "pls i need advert for my shop, we sell shoes and bags cheap price,
// Kano, call 0803 123 4567 make it fine". The model works out the story; code pulls out the facts that must be exact
// (phone and WhatsApp numbers, emails, websites, handles, prices and offers) so the ad shows them as written, never
// invents one, and always ends on the way to reach the business.

import { type Beat, fixStoryboard, type Storyboard } from './storyboard.ts';
import type { Aspect } from './storyboard.ts';

export interface AdFacts {
  /** How to reach the business, exactly as written, with a label: "Call 0803 123 4567", "WhatsApp 0812…", an email. */
  contacts: string[];
  /** Prices and offers as written: "2500 naira", "₦2,500", "20% off", "free delivery", "1 year warranty". */
  offers: string[];
  /** The business's name, when the request states it plainly ("called GreenFix", "my company GreenFix"). */
  name?: string;
  /** Where it is ("in Kano", "at Lekki"). */
  place?: string;
  /** A job advert rather than a sales one. */
  hiring: boolean;
}

const AD_WORD = String.raw`(?:ad|ads|advert|adverts|advertisement|advertisements|advertising|commercial|commercials|promo|promos|promotion)`;
/** "I need an advert for my shop", "do advertisement for my company", "ad for my car wash", "make a promo video". */
const AD_REQUEST = new RegExp(
  [
    String.raw`\b(make|create|produce|generate|do|design|need|want|give me|help me(?: with)?|prepare|build|shoot|render)\b[^.?!\n]{0,40}\b${AD_WORD}\b`,
    String.raw`\b${AD_WORD}\s+(video\s+)?(for|about|of)\s+(my|our|a|an|the|me)\b`,
    String.raw`^\s*${AD_WORD}\b`,
  ].join('|'),
  'i',
);
/** The ad is meant as text or a picture, not a video: ARO writes it in chat instead. */
const AD_NOT_VIDEO = /\b(write|draft|copywrit\w*|ad copy|copy for|caption|captions|slogan|tagline|headline|flyer|poster|banner|billboard|radio|jingle|text message|sms|email campaign|google ads|facebook ads? (account|manager)|ads manager|ad account|ad budget|run ads|running ads)\b/i;
/** A question about ads ("how do I run Facebook ads?") is answered in chat. */
const QUESTION = /^\s*(how|why|what|when|where|which|who|is|are|does|should|explain|tell me about)\b|\b(run|running|boost|boosting)\b[^.?!\n]{0,25}\bads?\b/i;
const VIDEO_WORD = /\b(video|film|clip|reel|animation|animated|motion|tiktok|status|shorts)\b/i;

/** Is this a request for an ad video for the user's business? */
export function isAdRequest(text: string): boolean {
  const t = text.trim();
  if (!AD_REQUEST.test(t) || QUESTION.test(t)) return false;
  return !AD_NOT_VIDEO.test(t) || VIDEO_WORD.test(t) && !/\b(write|draft)\b/i.test(t);
}

const PHONE = /(?<![\w@])\+?\(?\d[\d\s().-]{5,}\d(?![\w@])/g;
const EMAIL = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
const URL = /\b(?:https?:\/\/|www\.)[^\s,;]+|\b[\w-]+\.(?:com|ng|net|org|co|io|shop|store|africa|app|biz|info|me|online)(?:\.[a-z]{2})?(?:\/[^\s,;]*)?/gi;
const HANDLE = /(?<![\w.@])@[A-Za-z0-9_.]{2,30}/g;
const CURRENCY = /(?:[₦$€£¥₹]|\b(?:ngn|usd|ksh|kes|ghs|zar|r)\s?)\d[\d,.]*\s?(?:k|m)?\b|\b\d[\d,.]*\s?(?:k\s)?(?:naira|dollars?|cedis?|shillings?|rand|euros?|pounds?|rupees?|dirhams?|cfa|francs?)\b/gi;
const OFFER = /\b\d{1,3}\s?%\s?(?:off|discount)\b|\b(?:free\s+(?:delivery|shipping|installation|consultation|trial|wifi|parking|registration))\b|\bbuy\s+\d+\s+get\s+\d+(?:\s+free)?\b|\b\d+[- ]?(?:year|month|week|day)s?\s+warranty\b/gi;
/** Words that start a sentence of the request, not a business name ("I Need", "Please Make", "Call"). */
const LEADING = /^(?:(?:I|We|My|Our|Pls|Please|Make|Create|Call|Whatsapp|WhatsApp|Hey|Hello|Hi|The|This|Get|Buy|Visit|Come|Need|Want|Can|Help|Ad|Advert)\b\s*)+/i;
const digits = (s: string) => s.replace(/\D/g, '');
const tidy = (s: string) => s.replace(/\s+/g, ' ').replace(/[.,;:]+$/, '').trim();

/** The facts in a request that the ad must show exactly (and may not invent). */
export function adFacts(text: string): AdFacts {
  const t = text.slice(0, 4_000);
  const emails = [...t.matchAll(EMAIL)].map((m) => m[0]);
  const withoutEmails = t.replace(EMAIL, ' ');
  const contacts: string[] = [];
  for (const m of withoutEmails.matchAll(PHONE)) {
    const n = digits(m[0]);
    if (n.length < 7 || n.length > 15) continue;
    // A price or a year is not a phone number: phone numbers are long, or start with 0 or +.
    if (n.length < 9 && !/^[+0]/.test(m[0].trim())) continue;
    const before = withoutEmails.slice(Math.max(0, (m.index ?? 0) - 24), m.index).toLowerCase();
    contacts.push(`${/whats\s?app|\bwa\b/.test(before) ? 'WhatsApp' : 'Call'} ${tidy(m[0])}`);
  }
  contacts.push(...emails);
  for (const m of withoutEmails.matchAll(URL)) if (!/^\d/.test(m[0])) contacts.push(tidy(m[0]));
  for (const m of withoutEmails.matchAll(HANDLE)) {
    const before = withoutEmails.slice(Math.max(0, (m.index ?? 0) - 20), m.index).toLowerCase();
    contacts.push(/tik\s?tok/.test(before) ? `TikTok ${m[0]}` : /insta|\big\b/.test(before) ? `Instagram ${m[0]}` : m[0]);
  }
  const offers = [...new Set([...t.matchAll(CURRENCY), ...t.matchAll(OFFER)].map((m) => tidy(m[0])))];
  const name = t.match(/\b(?:called|named|name is|brand is|business is|company is)\s+([A-Z0-9][\w&'’.-]*(?:\s+[A-Z0-9][\w&'’.-]*){0,3})/)?.[1] ??
    t.match(/\bmy\s+(?:company|business|shop|store|brand|restaurant|salon|bakery|boutique|pharmacy|school|clinic|hotel|kitchen|startup)\s*[,:-]?\s+([A-Z][\w&'’.-]*(?:\s+[A-Z][\w&'’.-]*){0,3})/)?.[1];
  // A run of two to four capitalised words ("Mama Ngozi Kitchen"), without the request words a sentence starts with.
  const named = name ? undefined : [...t.matchAll(/\b(\p{Lu}[\p{L}&'’-]*(?:\s+\p{Lu}[\p{L}&'’-]*){1,4})\b/gu)]
    .map((m) => m[1].replace(LEADING, '').trim()).find((x) => x.split(/\s+/).length >= 2 && !LEADING.test(x));
  const place = t.match(/\b(?:in|at|located in|based in|around)\s+([A-Z][a-zA-Z]+(?:[ -][A-Z][a-zA-Z]+){0,2})/)?.[1];
  return {
    contacts: [...new Set(contacts)].slice(0, 4),
    offers: offers.slice(0, 6),
    ...(name ?? named ? { name: tidy(name ?? named!) } : {}),
    ...(place && !/^(The|My|Our|This|That)$/.test(place) ? { place } : {}),
    hiring: /\b(hiring|vacanc(y|ies)|job (opening|offer)s?|recruit\w*|apply (now|today|at|to|via)|we need (staff|drivers|workers|sales\w*))\b/i.test(t),
  };
}

/** The director's brief for an ad: how a good small-business ad is built, and the facts it may use exactly. */
export function adDirection(f: AdFacts): string {
  return [
    'This is an ad for the user\'s own business. The request may be short, messy or misspelled: work out what they sell, to whom,',
    'where, the offer and how to reach them, and write clean, confident copy in the language of the request (never copy their typos).',
    f.hiring
      ? 'It is a job advert: 1) hook: the role ("Drivers wanted"); 2) what the job is; 3) what they offer (only what the request says); 4) end: how to apply.'
      : 'Shape: 1) hook in under 6 words: the customer\'s problem or the offer; 2) what the business sells; 3) why choose them (only reasons the ' +
        'request gives: fast, affordable, warranty, delivery...); 4) the offer or price as a number beat, exactly as given; 5) end beat: a short ' +
        'call to action ("Order today", "Call now", "Visit us") with the contact in "sub".',
    ...(f.name ? [`Business name: ${f.name}. Use it in the title or the end beat.`] : []),
    ...(f.place ? [`Place: ${f.place}.`] : []),
    ...(f.offers.length ? [`Prices and offers, exactly as written: ${f.offers.join('; ')}.`] : []),
    f.contacts.length
      ? `Contact, exactly as written, in the end beat's "sub": ${f.contacts.join(' · ')}.`
      : 'The request gives no phone, WhatsApp, email or website: end on the business name or place, and do not make one up.',
    'Never invent a price, discount, phone number, address, website, opening hours, customer count, rating or review.',
  ].join('\n');
}

/** The shape and length of an ad when the request does not say: vertical (WhatsApp Status, Instagram, TikTok), 15 s. */
export const AD_DEFAULTS: { aspect: Aspect; seconds: number } = { aspect: '9:16', seconds: 15 };

function contactKeys(f: AdFacts): string[] {
  return f.contacts.map((c) => (digits(c).length >= 7 ? digits(c) : c.toLowerCase().replace(/^(call|whatsapp|instagram|tiktok)\s+/, '')));
}

/** Whether `s` shows one of the request's contacts. */
const showsContact = (s: string, keys: string[]) => keys.some((k) => (/^\d+$/.test(k) ? digits(s).includes(k) : s.toLowerCase().includes(k)));

/** Removes phone numbers, emails, websites and handles that are not the request's own. */
function stripInvented(s: string, brief: string, keys: string[]): string {
  const b = brief.toLowerCase();
  const known = (m: string) => showsContact(m, keys) || b.includes(m.toLowerCase());
  return s
    .replace(EMAIL, (m) => (known(m) ? m : ''))
    .replace(URL, (m) => (known(m) || /^\d/.test(m) ? m : ''))
    .replace(HANDLE, (m) => (known(m) ? m : ''))
    .replace(PHONE, (m) => (digits(m).length >= 9 && !known(m) && !b.includes(digits(m)) ? '' : m))
    .replace(/\s*(·|\||,)\s*(?=(·|\||,|$))/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** Every figure in `s` is in the request (prices, discounts, years of warranty): ads never show a figure the user did not give. */
function figuresKnown(s: string, brief: string): boolean {
  const b = digits(brief) ? brief.replace(/[,\s]/g, '') : '';
  return (s.match(/\d+(?:[.,]\d+)*/g) ?? []).every((f) => b.includes(f.replace(/[,\s]/g, '')));
}

/**
 * Makes a directed ad safe: contacts the request did not give are removed, a beat with a figure the request did not give
 * is left out, and the end beat carries the request's contact when no beat shows it. Returns the notes on what changed.
 */
export function guardAd(s: Storyboard, f: AdFacts, brief: string): { storyboard: Storyboard; notes: string[] } {
  const keys = contactKeys(f);
  const notes = new Set<string>();
  const beats: Beat[] = [];
  s.beats.forEach((b, i) => {
    const last = i === s.beats.length - 1;
    const text = stripInvented(b.text, brief, keys);
    const sub = b.sub ? stripInvented(b.sub, brief, keys) : undefined;
    const items = b.items?.map((x) => stripInvented(x, brief, keys)).filter(Boolean);
    if (text !== b.text || (sub ?? '') !== (b.sub ?? '') || (items?.length ?? 0) !== (b.items?.length ?? 0)) {
      notes.add('Left out contact details that were not in your request.');
    }
    const shown = [text, ...(items ?? []), ...(b.kind === 'chart' ? [] : [sub ?? ''])].join(' ');
    if (!last && b.kind !== 'chart' && !figuresKnown(stripInvented(shown, '', keys).replace(PHONE, ''), brief)) {
      notes.add('Left out a figure that was not in your request.');
      return;
    }
    if (!text && !last) return;
    beats.push({ ...b, text: text || b.text, ...(sub ? { sub } : { sub: undefined }), ...(items ? { items } : {}) });
  });
  const end = beats.at(-1)!;
  if (end && f.contacts.length && !beats.some((b) => showsContact([b.text, b.sub ?? '', ...(b.items ?? [])].join(' '), keys))) {
    end.sub = f.contacts.slice(0, 2).join(' · ').slice(0, 80);
    notes.add(`Put your contact on the last scene: ${f.contacts.slice(0, 2).join(' · ')}.`);
  }
  if (end && end.sub === undefined) delete end.sub;
  return { storyboard: { ...s, beats }, notes: [...notes] };
}

/** Request words that are not part of the ad ("pls i need advert for my", "make it fine", "thanks"). */
const ASKING = new RegExp(
  String.raw`^(?:hey\s+aro[,\s]+)?(?:pls|please|plz|abeg|kindly|hello|hi)?\s*(?:can you|could you|i want(?: you to)?|i need|help me(?: with)?|make|create|do|design|give me)?\s*(?:me\s+)?(?:an?\s+|some\s+)?(?:short\s+|nice\s+|good\s+)?${AD_WORD}\b\s*(?:video\s*)?(?:for|about|of)?\s*(?:my|our|me)?\s*`,
  'i',
);
const ASKING_ONLY = new RegExp(String.raw`^(?:pls|please|i need|i want|can you|help me)?\s*(?:an?\s+)?${AD_WORD}\b`, 'i');
/** A clause that asks for the ad rather than saying something for it ("make a short ad video"). */
const REQUEST_CLAUSE = new RegExp(String.raw`^(?:pls|please|kindly|abeg)?\s*(?:make|create|do|design|produce|render|give me|i need|i want|help me)\b.*\b(?:${AD_WORD}|video|clip|reel)\b`, 'i');
/** Words that point at a contact ("apply at", "call us on", "whatsapp"). */
const CONTACT_WORDS = String.raw`call(?:\s+us)?|whats\s?app|wa|apply|email|e-mail|mail|dm|ig|instagram|tiktok|visit|website|at|on|via|to|us|me`;
const FILLER = /^(make it|let it be|i want it|thanks?|thank you|asap|urgent|pls|please|nice|fine|good)\b/i;

/** An ad built from the request itself, when the director does not answer: its own phrases, the offer, then the contact. */
export function adFallback(brief: string, f: AdFacts, opts: { seconds?: number; aspect?: Aspect } = {}): { storyboard: Storyboard; notes: string[] } {
  const keys = contactKeys(f);
  const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1);
  // A clause that gives a contact is left for the end beat; filler ("make it fine") is dropped.
  const hasContact = (c: string) => [EMAIL, URL, HANDLE].some((re) => c.match(re)) || [...c.matchAll(PHONE)].some((m) => digits(m[0]).length >= 7);
  // Contacts come out before the request is cut into clauses (an email or website would be cut at its dots), with the
  // words that point at them ("apply at", "call us on"); they are shown on the end beat.
  const plain = brief.replace(ASKING, '')
    .replace(new RegExp(String.raw`(?:\b(?:${CONTACT_WORDS})\b[\s:]*)*(?:${EMAIL.source}|${URL.source}|${HANDLE.source})`, 'gi'), ' ')
    .replace(new RegExp(String.raw`(?:\b(?:${CONTACT_WORDS})\b[\s:]*)*(?:${PHONE.source})`, 'gi'), (m) => (digits(m).length >= 7 ? ' ' : m));
  const clauses = plain.split(/[.,;!?\n]+|\s+-\s+/).map(tidy)
    .filter((c) => c && !FILLER.test(c) && !hasContact(c) && !showsContact(c, keys) && !ASKING_ONLY.test(c) && !REQUEST_CLAUSE.test(c))
    .filter((c) => !new RegExp(String.raw`(?:^|\s)(?:${CONTACT_WORDS})$`, 'i').test(c))
    // The name is the title already: a clause that only says it again is dropped.
    .filter((c) => !f.name || !c.includes(f.name) || c.split(/\s+/).length > f.name.split(/\s+/).length + 1);
  const price = f.offers.find((o) => /\d/.test(o));
  // The price is its own big number, with what it is for as its label ("Jollof rice" · 2500 naira).
  let priceLabel: string | undefined;
  const lines = clauses.flatMap((c) => {
    if (price && c.includes(price)) {
      const rest = tidy(c.replace(price, '').replace(/\s+(for|at|is|only)\s*$/i, ''));
      if (rest && !priceLabel) priceLabel = cap(rest);
      return [];
    }
    if (c.split(/\s+/).length >= 2) return f.offers.includes(c) ? [] : [cap(c)];
    // A lone capitalised word is usually the town ("…cheap price, Kano, call…").
    return !f.place && /^\p{Lu}\p{Ll}{2,}$/u.test(c) ? [`In ${c}`] : [];
  });
  const title = f.name ?? lines.shift() ?? (f.place ? `Now in ${f.place}` : 'Now open');
  const draft: Partial<Storyboard> = {
    title,
    beats: [
      { kind: 'title', text: title, ...(f.place && f.name ? { sub: f.place } : {}), seconds: 0 },
      ...lines.slice(0, 4).map((text) => ({ kind: 'statement' as const, text, seconds: 0 })),
      ...(price ? [{ kind: 'number' as const, text: price, ...(priceLabel ? { sub: priceLabel } : {}), seconds: 0 }] : []),
      { kind: 'end', text: f.hiring ? 'Apply today' : f.contacts.some((c) => /^(Call|WhatsApp)/.test(c)) ? 'Call now' : 'Visit us today',
        ...(f.contacts.length ? { sub: f.contacts.slice(0, 2).join(' · ').slice(0, 80) } : {}), seconds: 0 },
    ],
  };
  const out = fixStoryboard(draft, { ...opts, brief });
  return { storyboard: out.storyboard, notes: ['Built from your words directly (the storyboard step did not return a usable plan).'] };
}

/** What the ad is for, in a few words, for the plan's title: the name, else "your shop" / "your car wash". */
export function adSubject(text: string, f: AdFacts = adFacts(text)): string {
  if (f.name) return f.name;
  const m = text.match(/\bfor\s+(?:my|our)\s+([\p{L}' -]{2,30}?)(?=\s*[,.;!?]|\s+(?:we|in|at|with|that|which|call|and|called|named|business|located)\b|$)/iu);
  // The user's own capitals stay ("your Toyota dealership"); a shouted "MY SHOP" is not kept.
  const words = m?.[1].trim().split(/\s+/).map((w) => (w.length > 1 && w === w.toUpperCase() ? w.toLowerCase() : w)).join(' ');
  return words ? `your ${words}` : f.hiring ? 'hiring' : 'your business';
}
