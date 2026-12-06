// ARO Video 1.0: the composer. Turns a checked storyboard into a HyperFrames composition (HTML + CSS).
//
// ARO's own motion kit: curated looks (no purple-blue "AI" gradients, no glows), type pairings from
// Google Fonts (SIL OFL), and CSS-only motion (HyperFrames seeks CSS animations frame by frame, so no
// GSAP is needed). Every text is escaped; nothing here runs user code. Deterministic: the same
// storyboard always renders the same frames.

import { type Aspect, type Beat, type Storyboard, totalSeconds } from './storyboard.ts';

interface Look {
  bg: string;
  fg: string;
  muted: string;
  accent: string;
  /** Strength of the film grain (0-1). */
  grain: number;
}

export const LOOK_STYLES: Record<string, Look> = {
  ink: { bg: '#0e1311', fg: '#efe9dd', muted: '#9aa39d', accent: '#e3a93b', grain: 0.07 },
  paper: { bg: '#f2ede3', fg: '#1c1a17', muted: '#6f6a61', accent: '#c2410c', grain: 0.09 },
  forest: { bg: '#10261f', fg: '#e8efe6', muted: '#9db6a8', accent: '#a7d38f', grain: 0.07 },
  clay: { bg: '#2b1e18', fg: '#f3e7dc', muted: '#c2a998', accent: '#e88b5d', grain: 0.08 },
  tide: { bg: '#0d2233', fg: '#e6f0f5', muted: '#8fb0c2', accent: '#5ec2c6', grain: 0.06 },
  sun: { bg: '#ffd447', fg: '#1b1a17', muted: '#5b4f2e', accent: '#1b1a17', grain: 0.08 },
  mono: { bg: '#f7f7f5', fg: '#111111', muted: '#6b6b6b', accent: '#111111', grain: 0.05 },
  night: { bg: '#0b0d12', fg: '#e9edf3', muted: '#8a93a3', accent: '#7cc4ff', grain: 0.06 },
};

interface TypePair {
  display: string;
  body: string;
  displayWeight: number;
  tracking: string;
  upper?: boolean;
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
  editorial: { display: 'Fraunces', body: 'Inter Tight', displayWeight: 600, tracking: '-0.02em' },
  grotesk: { display: 'Space Grotesk', body: 'Space Grotesk', displayWeight: 700, tracking: '-0.03em' },
  classic: { display: 'EB Garamond', body: 'EB Garamond', displayWeight: 600, tracking: '-0.01em' },
  condensed: { display: 'Barlow Condensed', body: 'Barlow', displayWeight: 700, tracking: '0.01em', upper: true },
  technical: { display: 'IBM Plex Sans', body: 'IBM Plex Mono', displayWeight: 600, tracking: '-0.015em' },
};

export const SIZES: Record<Aspect, { w: number; h: number; title: number; big: number; body: number; pad: number }> = {
  '16:9': { w: 1920, h: 1080, title: 156, big: 340, body: 56, pad: 160 },
  '9:16': { w: 1080, h: 1920, title: 124, big: 280, body: 50, pad: 96 },
  '1:1': { w: 1080, h: 1080, title: 110, big: 250, body: 44, pad: 96 },
};

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const r1 = (n: number) => Math.round(n * 100) / 100;

/** Words that each rise in turn (stagger in seconds). */
const risingWords = (text: string, start: number, stagger: number) =>
  text.split(/\s+/).filter(Boolean)
    .map((w, i) => `<span class="w"><span style="animation-delay:${r1(start + i * stagger)}s">${esc(w)}</span></span>`).join(' ');

function beatBody(b: Beat): string {
  switch (b.kind) {
    case 'title':
      return `<div class="stack"><div class="rule" style="animation-delay:.25s"></div>` +
        `<h1 class="display title">${risingWords(b.text, 0.05, 0.09)}</h1>` +
        (b.sub ? `<p class="sub fade" style="animation-delay:.55s">${esc(b.sub)}</p>` : '') + `</div>`;
    case 'statement':
      return `<div class="stack"><h2 class="display statement">${risingWords(b.text, 0.05, 0.07)}</h2>` +
        (b.sub ? `<p class="sub fade" style="animation-delay:.6s">${esc(b.sub)}</p>` : '') + `</div>`;
    case 'number':
      return `<div class="stack center"><div class="display big pop">${esc(b.text)}</div>` +
        (b.sub ? `<p class="label fade" style="animation-delay:.4s">${esc(b.sub)}</p>` : '') + `</div>`;
    case 'list':
      return `<div class="stack"><h2 class="display listhead">${risingWords(b.text, 0.05, 0.07)}</h2><ul class="items">` +
        (b.items ?? []).map((it, i) => `<li class="slide" style="animation-delay:${r1(0.35 + i * 0.22)}s"><i></i>${esc(it)}</li>`).join('') +
        `</ul></div>`;
    case 'quote':
      return `<div class="stack"><div class="mark fade" style="animation-delay:0s">“</div>` +
        `<blockquote class="display quote">${b.text.split(/\s+/).filter(Boolean)
          .map((w, i) => `<span class="fade" style="animation-delay:${r1(0.15 + i * 0.05)}s">${esc(w)}</span>`).join(' ')}</blockquote>` +
        (b.sub ? `<p class="sub fade" style="animation-delay:${r1(0.4 + b.text.split(/\s+/).length * 0.05)}s">— ${esc(b.sub)}</p>` : '') + `</div>`;
    case 'end':
      return `<div class="stack center"><h2 class="display end">${risingWords(b.text, 0.05, 0.08)}</h2>` +
        `<div class="rule center" style="animation-delay:.45s"></div>` +
        (b.sub ? `<p class="sub fade" style="animation-delay:.6s">${esc(b.sub)}</p>` : '') + `</div>`;
  }
}

/** The HyperFrames composition (index.html) for a storyboard. */
export function composeVideo(s: Storyboard): string {
  const look = LOOK_STYLES[s.look] ?? LOOK_STYLES.ink;
  const type = TYPE_STYLES[s.type] ?? TYPE_STYLES.editorial;
  const z = SIZES[s.aspect] ?? SIZES['16:9'];
  const total = totalSeconds(s);
  let t = 0;
  const sections = s.beats.map((b, i) => {
    const start = r1(t);
    t += b.seconds;
    const last = i === s.beats.length - 1;
    // Each beat drifts slowly for its whole length and leaves in its last 0.3 s (the last beat holds).
    return `<section id="b${i + 1}" class="clip beat k-${b.kind}" data-start="${start}" data-duration="${r1(b.seconds)}" data-track-index="0">` +
      `<div class="count fade" style="animation-delay:.1s">${String(i + 1).padStart(2, '0')} / ${String(s.beats.length).padStart(2, '0')}</div>` +
      `<div class="cam" style="animation-duration:${r1(b.seconds)}s">` +
      `<div class="out" style="${last ? '' : `animation-delay:${r1(Math.max(0, b.seconds - 0.3))}s`}${last ? 'animation:none' : ''}">${beatBody(b)}</div>` +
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
  .cam { width: 100%; animation-name: drift; animation-timing-function: linear; animation-fill-mode: both; }
  @keyframes drift { from { transform: scale(1); } to { transform: scale(1.035); } }
  .out { animation: leave .3s cubic-bezier(.7,0,.84,0) both; animation-play-state: running; }
  @keyframes leave { from { opacity: 1; transform: translateY(0); } to { opacity: 0; transform: translateY(-${Math.round(z.h * 0.02)}px); } }
  .count { position: absolute; top: ${Math.round(z.pad * 0.55)}px; left: ${z.pad}px; font-size: ${Math.round(z.body * 0.5)}px; letter-spacing: .18em;
    color: ${look.muted}; font-variant-numeric: tabular-nums; }
  .stack { display: flex; flex-direction: column; align-items: flex-start; gap: ${Math.round(z.body * 0.6)}px; max-width: ${Math.round(z.w * 0.82)}px; }
  .stack.center { align-items: center; text-align: center; margin: 0 auto; }
  .display { font-family: ${fontStack(type.display)}; font-weight: ${type.displayWeight}; letter-spacing: ${type.tracking}; margin: 0;
    line-height: 1.04; ${type.upper ? 'text-transform: uppercase;' : ''} }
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
  .slide { animation: slide .7s cubic-bezier(.16,1,.3,1) both; }
  @keyframes slide { from { opacity: 0; transform: translateX(-${Math.round(z.body * 0.8)}px); } to { opacity: 1; transform: none; } }
</style>
</head>
<body>
  <div id="root" data-composition-id="root" data-no-timeline data-start="0" data-duration="${r1(total)}" data-width="${z.w}" data-height="${z.h}">
    ${sections}
  </div>
</body>
</html>
`;
}
