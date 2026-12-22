// Fulfulde in Adlam (𞤀𞤣𞤤𞤢𞤥) and in Latin letters: the same language in two scripts.
//
// Models cut Adlam into about eight times as many pieces as the same sentence in Latin letters, and hardly any text to learn
// from exists in it. So ARO's models read and write Fulfulde in Latin letters, and this puts the user's script back.
// Letters: the Unicode block Adlam (U+1E900–1E95F).

import { looksForeign } from './message_language.ts';

const LETTERS = 'a d l m b s p ɓ r e f i o ɗ ƴ w n k y u j c h q g ñ t ŋ v x gb z kp sh'.split(' ');
const CAPITAL = 0x1e900;
const SMALL = 0x1e922;
const ALIF_LONG = '\u{1E944}';
const VOWEL_LONG = '\u{1E945}';
const DOUBLED = '\u{1E946}';
const HAMZA = '\u{1E947}';
const ZERO = 0x1e950;
const VOWEL = /^[aeiou]$/;
const MARKS: Record<string, string> = { '?': '؟', ',': '⹁', ';': '⁏' };

const toLetter = new Map<string, string>();
const fromLetter = new Map<string, string>();
LETTERS.forEach((l, i) => {
  const small = String.fromCodePoint(SMALL + i);
  const capital = String.fromCodePoint(CAPITAL + i);
  const title = l[0]!.toUpperCase() + l.slice(1);
  toLetter.set(l, small).set(title, capital).set(l.toUpperCase(), capital);
  fromLetter.set(small, l).set(capital, title);
});
const fromMark = new Map([...Object.entries(MARKS).map(([l, a]) => [a, l] as const), ['،', ','], ['؛', ';']]);

const ADLAM = /[\u{1E900}-\u{1E95F}]/gu;

/** True when most of the letters are Adlam. */
export function isAdlam(text: string): boolean {
  const adlam = text.match(ADLAM)?.length ?? 0;
  return adlam > 1 && adlam * 2 > (text.match(/[\p{L}\u{1E944}-\u{1E95F}]/gu)?.length ?? 0);
}

/** Adlam letters, digits and marks in Latin letters; everything else stays. Text without Adlam comes back unchanged. */
export function adlamToLatin(text: string): string {
  if (text.search(ADLAM) < 0) return text;
  let out = '';
  let last = '';
  for (const c of text) {
    const p = c.codePointAt(0)!;
    let next = fromLetter.get(c);
    if (next === undefined) {
      if (c === ALIF_LONG || c === VOWEL_LONG || c === DOUBLED) next = last.toLowerCase();
      else if (c === HAMZA) next = "'";
      else if (p >= ZERO && p < ZERO + 10) next = String(p - ZERO);
      // The marks that open a question or an exclamation, and the small dots for sounds of other languages.
      else if (p >= 0x1e948 && p < 0x1e960) next = '';
      else next = fromMark.get(c) ?? c;
    } else last = next;
    out += next;
  }
  return out;
}

/** Things that stay in Latin letters: code, links, addresses, file names, and ARO. */
const KEEP = /```[\s\S]*?(?:```|$)|`[^`\n]*`|\]\([^)\s]*\)|https?:\/\/[^\s)]+|\S+@\S+\.\S+|\b[\w-]+\.(?:pdf|docx?|pptx?|xlsx?|glb|mp4|png|jpe?g|webp|csv|txt|html?|js|ts|py|dart|json)\b|\bARO\b/g;

function convert(s: string): string {
  const c = [...s.replaceAll('ɲ', 'ñ').replaceAll('Ɲ', 'Ñ')];
  let out = '';
  for (let i = 0; i < c.length; i++) {
    const pair = c[i]! + (c[i + 1] ?? '');
    const both = pair.length === 2 && LETTERS.includes(pair.toLowerCase()) ? toLetter.get(pair) : undefined;
    if (both) {
      out += both;
      i++;
      continue;
    }
    const letter = toLetter.get(c[i]!);
    if (!letter) {
      out += /[0-9]/.test(c[i]!) ? String.fromCodePoint(ZERO + Number(c[i])) : MARKS[c[i]!] ?? c[i];
      continue;
    }
    out += letter;
    const low = c[i]!.toLowerCase();
    if (c[i + 1] !== low) continue;
    if (VOWEL.test(low)) out += low === 'a' ? ALIF_LONG : VOWEL_LONG;
    // A doubled consonant gets its mark only before a vowel; elsewhere both letters are written.
    else if (VOWEL.test((c[i + 2] ?? '').toLowerCase())) out += DOUBLED;
    else continue;
    i++;
  }
  return out;
}

/** Fulfulde in Latin letters, written in Adlam. Code, links, file names and "ARO" stay as they are. */
export function latinToAdlam(text: string): string {
  let out = '';
  let from = 0;
  for (const m of text.matchAll(KEEP)) {
    out += convert(text.slice(from, m.index)) + m[0];
    from = m.index + m[0].length;
  }
  return out + convert(text.slice(from));
}

/**
 * A model's answer in Adlam, also when it arrives in pieces: whole lines or sentences are turned as they come in. Code blocks
 * pass through, and so does English (a model that slipped, or a word it kept): in Adlam letters nobody could read it.
 */
export class AdlamStream {
  private rest = '';
  private inCode = false;
  private fulfulde = true;

  push(piece: string): string {
    this.rest += piece;
    const end = this.rest.lastIndexOf('\n') + 1;
    // A long paragraph goes out sentence by sentence, unless a link or a piece of code is still open in it.
    const stop = end || (/[`[<]|https?:/.test(this.rest) ? 0 : (this.rest.match(/^[\s\S]*[.!?]\s/)?.[0].length ?? 0));
    const ready = this.rest.slice(0, stop);
    this.rest = this.rest.slice(stop);
    return this.lines(ready);
  }

  end(): string {
    const ready = this.rest;
    this.rest = '';
    return this.lines(ready);
  }

  private lines(text: string): string {
    return text.split(/(?<=\n)/).map((line) => {
      if (/^\s*```/.test(line)) {
        this.inCode = !this.inCode;
        return line;
      }
      if (this.inCode) return line;
      // Two words say little about the language: they go with the text before them.
      if ((line.match(/\p{L}+/gu)?.length ?? 0) > 2) this.fulfulde = looksForeign(line);
      return this.fulfulde ? latinToAdlam(line) : line;
    }).join('');
  }
}

/** A whole text in Adlam, by the same rules. */
export function inAdlam(text: string): string {
  const s = new AdlamStream();
  return s.push(text) + s.end();
}
