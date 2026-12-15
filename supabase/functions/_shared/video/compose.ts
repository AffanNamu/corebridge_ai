// ARO Video 1.1: the composer. Turns a checked storyboard into a HyperFrames composition (HTML + CSS).
//
// ARO's own motion kit: curated looks (no purple-blue "AI" gradients, no glows), type pairings from
// Google Fonts (SIL OFL), and CSS-only motion (HyperFrames seeks CSS animations frame by frame, so no
// GSAP is needed). Every text is escaped; nothing here runs user code. Deterministic: the same
// storyboard always renders the same frames. Type is sized in code (fitFont) from each font's measured
// letter widths, so a long word or line shrinks to fit the frame instead of running off it.

import { type Aspect, type Beat, isScene, type SceneKind, type Storyboard, totalSeconds } from './storyboard.ts';
import { brandCta, brandEnd, type SceneCtx, sceneBackground, sceneBody, sceneCss, sceneCues } from './scenes.ts';

export interface Look {
  bg: string;
  fg: string;
  muted: string;
  accent: string;
  /** Strength of the film grain (0-1). */
  grain: number;
  /** Two more colours for product cards fanned behind the main one (scenes.ts). */
  alts: [string, string];
}

export const LOOK_STYLES: Record<string, Look> = {
  ink: { bg: '#0e1311', fg: '#efe9dd', muted: '#9aa39d', accent: '#e3a93b', grain: 0.07, alts: ['#3f6f5a', '#efe9dd'] },
  paper: { bg: '#f2ede3', fg: '#1c1a17', muted: '#6f6a61', accent: '#c2410c', grain: 0.09, alts: ['#1f4e79', '#e7c66b'] },
  forest: { bg: '#10261f', fg: '#e8efe6', muted: '#9db6a8', accent: '#a7d38f', grain: 0.07, alts: ['#e8b04b', '#5f8f74'] },
  clay: { bg: '#2b1e18', fg: '#f3e7dc', muted: '#c2a998', accent: '#e88b5d', grain: 0.08, alts: ['#7aa095', '#f3e7dc'] },
  tide: { bg: '#0d2233', fg: '#e6f0f5', muted: '#8fb0c2', accent: '#5ec2c6', grain: 0.06, alts: ['#f2b84b', '#2f6f8f'] },
  sun: { bg: '#ffd447', fg: '#1b1a17', muted: '#5b4f2e', accent: '#1b1a17', grain: 0.08, alts: ['#ff6b3d', '#2f5fd0'] },
  mono: { bg: '#f7f7f5', fg: '#111111', muted: '#6b6b6b', accent: '#111111', grain: 0.05, alts: ['#d9d9d6', '#5f5f5f'] },
  night: { bg: '#0b0d12', fg: '#e9edf3', muted: '#8a93a3', accent: '#7cc4ff', grain: 0.06, alts: ['#ffb347', '#3b4bd0'] },
  dusk: { bg: '#1f232b', fg: '#f3ece4', muted: '#a9a29b', accent: '#f29e6d', grain: 0.07, alts: ['#6fa7c8', '#f3ece4'] },
  linen: { bg: '#ede7db', fg: '#26231f', muted: '#6e665c', accent: '#2f6b4a', grain: 0.09, alts: ['#c98b5e', '#b8c4a0'] },
  ember: { bg: '#140e0c', fg: '#f7eee7', muted: '#ab9a90', accent: '#ff5a36', grain: 0.08, alts: ['#ffd166', '#3a86ff'] },
  slate: { bg: '#e3e8ed', fg: '#13202c', muted: '#526170', accent: '#1f55c0', grain: 0.05, alts: ['#f2a541', '#13202c'] },
  // A bright product-studio look: soft grey floor, near-black type, one strong colour for the product and the brand.
  studio: { bg: '#efeeec', fg: '#121212', muted: '#6f6c68', accent: '#ec400e', grain: 0.03, alts: ['#2f4de0', '#c5f060'] },
};

interface TypePair {
  display: string;
  body: string;
  displayWeight: number;
  tracking: string;
  upper?: boolean;
  /** Average advance widths in em of the display face (measured from the font files, tracking included). */
  em: Metrics;
}

/** Average advance widths in em: lowercase, uppercase, digits, space. */
export interface Metrics {
  lower: number;
  upper: number;
  digit: number;
  space: number;
}

const SERIF_FACES = new Set(['Fraunces', 'EB Garamond']);
const MONO_FACES = new Set(['IBM Plex Mono']);

/**
 * A font stack with a Noto fallback of the same kind. Most display faces lack letters that many languages need
 * (Hausa ɓ ɗ ƙ ƴ, Yoruba ẹ ọ ṣ, Igbo, Twi ɛ ɔ, ...); with Noto behind them the browser takes only the missing letters
 * from Noto at the same weight, so no letter is dropped or swapped for a look-alike.
 */
export function fontStack(family: string): string {
  if (SERIF_FACES.has(family)) return `'${family}', 'Noto Serif', serif`;
  if (MONO_FACES.has(family)) return `'${family}', 'Noto Sans Mono', monospace`;
  return `'${family}', 'Noto Sans', sans-serif`;
}

export const TYPE_STYLES: Record<string, TypePair> = {
  editorial: { display: 'Fraunces', body: 'Inter Tight', displayWeight: 600, tracking: '-0.02em', em: { lower: 0.516, upper: 0.693, digit: 0.573, space: 0.217 } },
  grotesk: { display: 'Space Grotesk', body: 'Space Grotesk', displayWeight: 700, tracking: '-0.03em', em: { lower: 0.511, upper: 0.578, digit: 0.563, space: 0.254 } },
  classic: { display: 'EB Garamond', body: 'EB Garamond', displayWeight: 600, tracking: '-0.01em', em: { lower: 0.434, upper: 0.659, digit: 0.503, space: 0.225 } },
  condensed: { display: 'Barlow Condensed', body: 'Barlow', displayWeight: 700, tracking: '0.01em', upper: true, em: { lower: 0.411, upper: 0.467, digit: 0.436, space: 0.2 } },
  technical: { display: 'IBM Plex Sans', body: 'IBM Plex Mono', displayWeight: 600, tracking: '-0.015em', em: { lower: 0.497, upper: 0.628, digit: 0.585, space: 0.236 } },
};

export const SIZES: Record<Aspect, { w: number; h: number; title: number; big: number; body: number; pad: number }> = {
  '16:9': { w: 1920, h: 1080, title: 156, big: 340, body: 56, pad: 160 },
  '9:16': { w: 1080, h: 1920, title: 124, big: 280, body: 50, pad: 96 },
  '1:1': { w: 1080, h: 1080, title: 110, big: 250, body: 44, pad: 96 },
};

/**
 * Captions (ARO Sound): where the caption line sits in each shape and how much room the scenes leave for it. On a
 * vertical video it sits above the bottom fifth, where phone apps put their own buttons and text.
 */
export const CAPTIONS: Record<Aspect, { size: number; bottom: number; zone: number; width: number }> = {
  '16:9': { size: 50, bottom: 70, zone: 190, width: 1500 },
  '9:16': { size: 52, bottom: 400, zone: 600, width: 920 },
  '1:1': { size: 42, bottom: 60, zone: 170, width: 920 },
};

/** Where the sandbox puts the timed caption lines (infra/sandbox/handler.py add_captions). */
export const CAPTION_MARK = '<!--aro:captions-->';

/** Scripts set one character per em, which may break between any two characters (CJK). */
const WIDE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]/u;
// A CJK character keeps the closing punctuation after it, so no line starts with "，" or "。".
const TOKENS = /\s+|[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef][、。，．！？：；」』）〉》】〕…ー）！？]*|[^\s\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\u3000-\u303f\uff00-\uffef]+/gu;

function charEm(c: string, m: Metrics, upper: boolean): number {
  if (WIDE.test(c)) return 1;
  if (/\p{M}/u.test(c)) return 0;
  if (/\p{Nd}/u.test(c)) return m.digit;
  if (/\p{Lu}/u.test(c) || (upper && /\p{L}/u.test(c))) return m.upper;
  if (/\p{L}/u.test(c)) return m.lower;
  return m.lower * 0.8; // punctuation and symbols
}

/**
 * The largest font size (≤ base) at which `text` fits `width` pixels in at most `maxLines` lines without breaking a
 * word: a greedy line wrap on measured letter widths, with a margin for wide letters. Never below `floor` × base
 * (the CSS still breaks a word as a last resort).
 */
export function fitFont(text: string, base: number, width: number, maxLines: number, m: Metrics, upper = false, floor = 0.38): number {
  const tokens: { em: number; gap: number }[] = [];
  let gap = false;
  for (const tok of text.match(TOKENS) ?? []) {
    if (/^\s+$/.test(tok)) {
      gap = true;
      continue;
    }
    tokens.push({ em: [...tok].reduce((sum, c) => sum + charEm(c, m, upper), 0) * 1.07, gap: gap ? m.space : 0 });
    gap = false;
  }
  const min = Math.round(base * floor);
  for (let size = base; size > min; size = Math.floor(size * 0.95)) {
    let lines = 1;
    let x = 0;
    let fits = true;
    for (const t of tokens) {
      const w = t.em * size;
      if (w > width) {
        fits = false;
        break;
      }
      if (x > 0 && x + t.gap * size + w > width) {
        lines++;
        x = w;
      } else {
        x += (x > 0 ? t.gap * size : 0) + w;
      }
    }
    if (fits && lines <= maxLines) return size;
  }
  return min;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const r1 = (n: number) => Math.round(n * 100) / 100;

/**
 * Words that each rise in turn (stagger in seconds). CJK text rises character by character (it has no spaces and may
 * break between any two characters); the whole reveal stays under about a second however long the line is.
 */
function risingWords(text: string, start: number, stagger: number): string {
  const parts: string[] = [];
  let space = false;
  for (const tok of text.match(TOKENS) ?? []) {
    if (/^\s+$/.test(tok)) space = true;
    else {
      parts.push(`${space && parts.length ? ' ' : ''}\u0000${tok}`);
      space = false;
    }
  }
  const step = Math.min(stagger, 1 / Math.max(1, parts.length));
  return parts.map((p, i) => {
    const [gap, word] = p.split('\u0000');
    return `${gap}<span class="w"><span style="animation-delay:${r1(start + i * step)}s">${esc(word)}</span></span>`;
  }).join('');
}

interface Frame {
  z: (typeof SIZES)[Aspect];
  type: TypePair;
  /** Width a line of display type may take (the text column, less a margin for the camera drift). */
  width: number;
  /** Extra lines a tall frame allows before type shrinks. */
  extraLines: number;
  /** Product scenes (scenes.ts). */
  scene: SceneCtx;
}

/** An inline font size that makes `text` fit (see fitFont). */
function sized(f: Frame, text: string, base: number, maxLines: number, floor?: number, fixedLines = false): string {
  const size = fitFont(text, base, f.width, maxLines + (fixedLines ? 0 : f.extraLines), f.type.em, !!f.type.upper, floor);
  // CJK glyphs are taller than Latin ones: give their lines more room.
  return `font-size:${size}px${WIDE.test(text) ? ';line-height:1.22' : ''}`;
}

function beatBody(b: Beat, f: Frame): string {
  const { z } = f;
  if (isScene(b.kind)) return sceneBody(b as Beat & { kind: SceneKind }, f.scene);
  if (b.kind === 'end' && f.scene.brand) return brandEnd(b, f.scene);
  switch (b.kind) {
    case 'title':
      return `<div class="stack"><div class="rule" style="animation-delay:.25s"></div>` +
        `<h1 class="display title" style="${sized(f, b.text, z.title, 3)}">${risingWords(b.text, 0.05, 0.09)}</h1>` +
        (b.sub ? `<p class="sub fade" style="animation-delay:.55s">${esc(b.sub)}</p>` : '') + `</div>`;
    case 'statement':
      return `<div class="stack"><h2 class="display statement" style="${sized(f, b.text, Math.round(z.title * 0.8), 4)}">${risingWords(b.text, 0.05, 0.07)}</h2>` +
        (b.sub ? `<p class="sub fade" style="animation-delay:.6s">${esc(b.sub)}</p>` : '') + `</div>`;
    case 'number':
      return `<div class="stack center"><div class="display big pop" style="${sized(f, b.text, z.big, 1, 0.25, true)}">${esc(b.text)}</div>` +
        (b.sub ? `<p class="label fade" style="animation-delay:.4s">${esc(b.sub)}</p>` : '') + `</div>`;
    case 'word':
      // One or two words, as large as the frame allows, letter by letter.
      let n = 0;
      return `<div class="stack center"><div class="display word" style="${sized(f, b.text, Math.round(z.big * 0.9), 2, 0.25)}">${
        b.text.split(/\s+/).filter(Boolean).map((word) => `<span class="nb">${
          [...word].map((c) => `<span class="w"><span style="animation-delay:${r1(0.04 + n++ * 0.045)}s">${esc(c)}</span></span>`).join('')
        }</span>`).join(' ')
      }</div>` + (b.sub ? `<p class="sub fade" style="animation-delay:.6s">${esc(b.sub)}</p>` : '') + `</div>`;
    case 'list':
      return `<div class="stack"><h2 class="display listhead" style="${sized(f, b.text, Math.round(z.title * 0.66), 2)}">${risingWords(b.text, 0.05, 0.07)}</h2><ul class="items">` +
        (b.items ?? []).map((it, i) => `<li class="slide" style="animation-delay:${r1(0.35 + i * 0.22)}s"><i></i>${esc(it)}</li>`).join('') +
        `</ul></div>`;
    case 'chart': {
      // Bars grow to scale, one after another; each figure is shown as the user wrote it.
      const bars = b.bars ?? [];
      const max = Math.max(...bars.map((x) => x.value), 0) || 1;
      return `<div class="stack chart"><h2 class="display listhead" style="${sized(f, b.text, Math.round(z.title * 0.6), 2)}">${risingWords(b.text, 0.05, 0.07)}</h2>` +
        `<div class="bars">` + bars.map((x, i) => {
          const at = r1(0.4 + i * 0.25);
          return `<div class="blabel fade" style="animation-delay:${at}s">${esc(x.label)}</div>` +
            `<div class="track"><div class="fill" style="width:${Math.max(2, Math.round((x.value / max) * 1000) / 10)}%;animation-delay:${r1(at + 0.1)}s"></div></div>` +
            `<div class="bval fade" style="animation-delay:${r1(at + 0.55)}s">${esc(x.display)}</div>`;
        }).join('') + `</div>` +
        (b.sub ? `<p class="label fade" style="animation-delay:${r1(0.6 + bars.length * 0.25)}s">${esc(b.sub)}</p>` : '') + `</div>`;
    }
    case 'quote':
      return `<div class="stack"><div class="mark fade" style="animation-delay:0s">“</div>` +
        `<blockquote class="display quote" style="${sized(f, b.text, Math.round(z.title * 0.6), 6)}">${b.text.split(/\s+/).filter(Boolean)
          .map((w, i) => `<span class="fade" style="animation-delay:${r1(0.15 + i * 0.05)}s">${esc(w)}</span>`).join(' ')}</blockquote>` +
        (b.sub ? `<p class="sub fade" style="animation-delay:${r1(0.4 + b.text.split(/\s+/).length * 0.05)}s">— ${esc(b.sub)}</p>` : '') + `</div>`;
    case 'end':
    default:
      return `<div class="stack center"><h2 class="display end" style="${sized(f, b.text, Math.round(z.title * 0.92), 3)}">${risingWords(b.text, 0.05, 0.08)}</h2>` +
        `<div class="rule center" style="animation-delay:.45s"></div>` +
        (b.sub ? `<p class="sub fade" style="animation-delay:.6s">${esc(b.sub)}</p>` : '') + `</div>`;
  }
}

/** The HyperFrames composition (index.html) for a storyboard. */
export function composeVideo(s: Storyboard): string {
  const look = LOOK_STYLES[s.look] ?? LOOK_STYLES.ink;
  const type = TYPE_STYLES[s.type] ?? TYPE_STYLES.editorial;
  const z = SIZES[s.aspect] ?? SIZES['16:9'];
  const cap = CAPTIONS[s.aspect] ?? CAPTIONS['16:9'];
  const total = totalSeconds(s);
  const width = Math.round(Math.min(z.w * 0.82, z.w - 2 * z.pad) * 0.95);
  const extraLines = s.aspect === '9:16' ? 2 : 0;
  const colors = { bg: look.bg, fg: look.fg, muted: look.muted, accent: look.accent, alts: look.alts };
  const scene: SceneCtx = {
    aspect: s.aspect, w: z.w, h: z.h, colors, brand: s.brand, esc,
    display: fontStack(type.display), body: fontStack(type.body), displayWeight: type.displayWeight,
    rise: (text, start, stagger) => risingWords(text, start, stagger),
    // On a wide frame a scene's headline has the left half; elsewhere the full column.
    fit: (text, base, lines, full = false) =>
      sized({ z, type, width: s.aspect === '16:9' && !full ? Math.round(width * 0.5) : width, extraLines, scene: undefined! }, text, base, lines),
  };
  const frame: Frame = { z, type, width, extraLines, scene };
  let t = 0;
  const sections = s.beats.map((b, i) => {
    const start = r1(t);
    t += b.seconds;
    const last = i === s.beats.length - 1;
    // Each beat drifts slowly for its whole length and leaves in its last 0.3 s (the last beat holds).
    // Product scenes and the brand's end scene have no beat counter; a beat on the accent colour fills the frame with it.
    const plain = !isScene(b.kind) && !(b.kind === 'end' && s.brand);
    const fill = sceneBackground(b, { brand: s.brand, accent: look.accent });
    return `<section id="b${i + 1}" class="clip beat k-${b.kind}" data-start="${start}" data-duration="${r1(b.seconds)}" data-track-index="0"${fill ? ` style="background:${fill}"` : ''}>` +
      (plain ? `<div class="count fade" style="animation-delay:.1s">${String(i + 1).padStart(2, '0')} / ${String(s.beats.length).padStart(2, '0')}</div>` : '') +
      `<div class="cam" style="animation-duration:${r1(b.seconds)}s">` +
      `<div class="out" style="${last ? '' : `animation-delay:${r1(Math.max(0, b.seconds - 0.3))}s`}${last ? 'animation:none' : ''}">${beatBody(b, frame)}</div>` +
      `</div></section>`;
  }).join('\n    ');

  const grain = `url("data:image/svg+xml;utf8,${encodeURIComponent(
    `<svg xmlns='http://www.w3.org/2000/svg' width='240' height='240'><filter id='n'><feTurbulence type='fractalNoise' baseFrequency='.9' numOctaves='2' seed='7' stitchTiles='stitch'/></filter><rect width='100%' height='100%' filter='url(#n)' opacity='1'/></svg>`,
  )}")`;

  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=${z.w}, height=${z.h}">
<title>${esc(s.title)}</title>
<style>
  html, body { margin: 0; background: ${look.bg}; }
  #root { position: relative; width: ${z.w}px; height: ${z.h}px; overflow: hidden; background: ${look.bg}; color: ${look.fg};
    font-family: ${fontStack(type.body)}; -webkit-font-smoothing: antialiased; }
  #root::after { content: ''; position: absolute; inset: 0; pointer-events: none; z-index: 5; background-image: ${grain};
    opacity: ${look.grain}; mix-blend-mode: overlay; }
  #root > section.beat { position: absolute; inset: 0; display: grid; place-items: center; padding: 0 ${z.pad}px; box-sizing: border-box; }
  /* min-width 0: a wide piece inside (a product fan) must not widen the beat and push it off centre. */
  .cam { width: 100%; min-width: 0; animation-name: drift; animation-timing-function: linear; animation-fill-mode: both; }
  @keyframes drift { from { transform: scale(1); } to { transform: scale(1.035); } }
  .out { animation: leave .3s cubic-bezier(.7,0,.84,0) both; animation-play-state: running; }
  @keyframes leave { from { opacity: 1; transform: translateY(0); } to { opacity: 0; transform: translateY(-${Math.round(z.h * 0.02)}px); } }
  .count { position: absolute; top: ${Math.round(z.pad * 0.55)}px; left: ${z.pad}px; font-size: ${Math.round(z.body * 0.5)}px; letter-spacing: .18em;
    color: ${look.muted}; font-variant-numeric: tabular-nums; }
  .stack { display: flex; flex-direction: column; align-items: flex-start; gap: ${Math.round(z.body * 0.6)}px; max-width: ${Math.round(z.w * 0.82)}px; }
  .stack.center { align-items: center; text-align: center; margin: 0 auto; }
  .display { font-family: ${fontStack(type.display)}; font-weight: ${type.displayWeight}; letter-spacing: ${type.tracking}; margin: 0;
    line-height: 1.04; overflow-wrap: break-word; ${type.upper ? 'text-transform: uppercase;' : ''} }
  .title { font-size: ${z.title}px; }
  .statement { font-size: ${Math.round(z.title * 0.8)}px; }
  .listhead { font-size: ${Math.round(z.title * 0.66)}px; }
  .end { font-size: ${Math.round(z.title * 0.92)}px; }
  .quote { font-size: ${Math.round(z.title * 0.6)}px; line-height: 1.18; font-style: ${type.display === 'Fraunces' || type.display === 'EB Garamond' ? 'italic' : 'normal'}; }
  .big { font-size: ${z.big}px; color: ${look.accent}; line-height: .9; letter-spacing: -0.04em; }
  .sub, .label { font-size: ${z.body}px; color: ${look.muted}; margin: 0; line-height: 1.3; max-width: ${Math.round(z.w * 0.7)}px; }
  .label { text-transform: uppercase; letter-spacing: .14em; font-size: ${Math.round(z.body * 0.62)}px; }
  .mark { font-family: ${fontStack(type.display)}; font-size: ${Math.round(z.title * 1.6)}px; line-height: .5; color: ${look.accent}; }
  .w { display: inline-block; overflow: hidden; vertical-align: top; padding-bottom: .08em; margin-bottom: -.08em; }
  .w > span { display: inline-block; animation: rise .85s cubic-bezier(.16,1,.3,1) both; }
  @keyframes rise { from { transform: translateY(108%); } to { transform: translateY(0); } }
  .fade { animation: fade .7s cubic-bezier(.16,1,.3,1) both; }
  @keyframes fade { from { opacity: 0; transform: translateY(${Math.round(z.body * 0.3)}px); } to { opacity: 1; transform: none; } }
  .pop { animation: pop 1s cubic-bezier(.16,1,.3,1) both; }
  @keyframes pop { from { opacity: 0; transform: scale(.72); filter: blur(14px); } to { opacity: 1; transform: none; filter: blur(0); } }
  .rule { width: ${Math.round(z.w * 0.08)}px; height: ${Math.max(4, Math.round(z.body * 0.12))}px; background: ${look.accent}; transform-origin: left;
    animation: grow .8s cubic-bezier(.16,1,.3,1) both; }
  .rule.center { transform-origin: center; margin-top: ${Math.round(z.body * 0.45)}px; }
  @keyframes grow { from { transform: scaleX(0); } to { transform: scaleX(1); } }
  .items { list-style: none; margin: 0; padding: 0; display: flex; flex-direction: column; gap: ${Math.round(z.body * 0.5)}px; }
  .items li { font-size: ${Math.round(z.body * 1.35)}px; display: flex; align-items: center; gap: ${Math.round(z.body * 0.45)}px; }
  .items li i { width: ${Math.round(z.body * 0.32)}px; height: ${Math.round(z.body * 0.32)}px; background: ${look.accent}; flex: none; }
  .word { line-height: .95; letter-spacing: -0.03em; color: ${look.fg}; }
  .word .nb { white-space: nowrap; }
  .stack.chart { width: 100%; }
  .bars { width: 100%; display: grid; grid-template-columns: minmax(0, max-content) 1fr max-content; align-items: center;
    column-gap: ${Math.round(z.body * 0.5)}px; row-gap: ${Math.round(z.body * 0.55)}px; }
  .blabel { font-size: ${Math.round(z.body * 0.9)}px; color: ${look.fg}; max-width: ${Math.round(z.w * 0.3)}px; line-height: 1.15; }
  .track { height: ${Math.round(z.body * 0.62)}px; background: color-mix(in srgb, ${look.muted} 22%, transparent); }
  .fill { height: 100%; background: ${look.accent}; transform-origin: left; animation: grow 1s cubic-bezier(.16,1,.3,1) both; }
  .bval { font-family: ${fontStack(type.display)}; font-weight: ${type.displayWeight}; font-size: ${Math.round(z.body * 1.05)}px;
    font-variant-numeric: tabular-nums; color: ${look.fg}; }
  .slide { animation: slide .7s cubic-bezier(.16,1,.3,1) both; }
  @keyframes slide { from { opacity: 0; transform: translateX(-${Math.round(z.body * 0.8)}px); } to { opacity: 1; transform: none; } }
  ${sceneCss({ aspect: s.aspect, colors, display: fontStack(type.display), body: fontStack(type.body), displayWeight: type.displayWeight })}
  #root.has-cap > section.beat { padding-bottom: ${cap.zone}px; }
  #root > .cap { position: absolute; left: 0; right: 0; margin: 0 auto; bottom: ${cap.bottom}px; z-index: 6; width: max-content;
    max-width: ${cap.width}px; box-sizing: border-box; padding: .26em .62em .3em; border-radius: .4em; text-align: center;
    font-family: ${fontStack(type.body)}; font-weight: 600; font-size: ${cap.size}px; line-height: 1.25; color: ${look.fg};
    background: color-mix(in srgb, ${look.bg} 84%, transparent); animation: capin .2s ease-out both; }
  .cap .cw { animation: capw .16s linear both; }
  @keyframes capin { from { opacity: 0; } to { opacity: 1; } }
  @keyframes capw { from { color: ${look.muted}; } to { color: ${look.fg}; } }
</style>
</head>
<body>
  <div id="root" data-composition-id="root" data-no-timeline data-start="0" data-duration="${r1(total)}" data-width="${z.w}" data-height="${z.h}">
    ${sections}
    ${CAPTION_MARK}
  </div>
</body>
</html>
`;
}

// ---------------------------------------------------------------------------------------------------- ARO Sound
// The sound effects follow the motion: each cue is timed to the animation it belongs to in beatBody above (keep the
// delays in step). The sandbox makes the sounds (infra/sandbox/handler.py sound_effect), so this is only a cue sheet.

export type CueKind = 'whoosh' | 'pop' | 'tick' | 'riser' | 'chime' | 'stamp' | 'hit';
export interface SoundCue {
  kind: CueKind;
  /** Seconds into the video (a riser ends here). */
  at: number;
  /** 0.1 to 1. */
  gain: number;
  /** A riser's length. */
  seconds?: number;
}

/** The music beds the sandbox can make, by mood. */
export const MUSIC_BEDS = ['calm', 'warm', 'pulse', 'bright', 'drive', 'deep'] as const;
export type MusicBed = (typeof MUSIC_BEDS)[number];

/** A bed that suits each look, when the director did not choose one. */
const LOOK_BEDS: Record<string, MusicBed> = {
  ink: 'pulse', paper: 'warm', forest: 'calm', clay: 'warm', tide: 'calm', sun: 'bright',
  mono: 'pulse', night: 'deep', dusk: 'deep', linen: 'calm', ember: 'drive', slate: 'pulse',
};

/** The bed for a storyboard: the director's choice ('none' = no music), else one that suits the look. */
export function musicFor(s: Storyboard): MusicBed | '' {
  if (s.music === 'none') return '';
  if ((MUSIC_BEDS as readonly string[]).includes(s.music ?? '')) return s.music as MusicBed;
  return LOOK_BEDS[s.look] ?? 'pulse';
}

/** The cue sheet for a storyboard. Under a voice-over the effects are quieter, so the words stay clear. */
export function soundCues(s: Storyboard, opts: { voice?: boolean } = {}): SoundCue[] {
  const cues: SoundCue[] = [];
  const level = opts.voice ? 0.7 : 1;
  const add = (kind: CueKind, at: number, gain: number, seconds?: number) =>
    cues.push({ kind, at: r1(Math.max(0, at)), gain: r1(gain * level), ...(seconds ? { seconds: r1(seconds) } : {}) });
  let t = 0;
  s.beats.forEach((b, i) => {
    const start = t;
    t += b.seconds;
    // The cut: the old beat leaves in its last 0.3 s, the new one rises; the whoosh peaks on the cut.
    if (i > 0 && b.kind !== 'end') add('whoosh', start - 0.25, 0.5);
    switch (b.kind) {
      case 'title':
        if (i === 0) add('hit', 0.05, 0.8);
        break;
      case 'number':
        add('pop', start + 0.12, 0.9);
        break;
      case 'word':
        add('stamp', start + 0.06, 0.8);
        break;
      case 'list':
        (b.items ?? []).forEach((_, k) => add('tick', start + 0.38 + k * 0.22, 0.6));
        break;
      case 'chart':
        (b.bars ?? []).forEach((_, k) => add('tick', start + 0.5 + k * 0.25, 0.55));
        break;
      case 'end': {
        const before = s.beats[i - 1]?.seconds ?? 0;
        if (i > 0 && before >= 1.6) add('riser', start, 0.5, Math.min(1.4, before - 0.3));
        if (s.brand) add('hit', start + 0.1, 0.7);
        if (s.brand && brandCta(b, s.brand)) add('pop', start + 1.0, 0.55);
        add('chime', start + 0.15, 0.7);
        break;
      }
      default:
        sceneCues(b, (kind, at, gain) => add(kind, start + at, gain));
    }
  });
  return cues.slice(0, 80);
}
