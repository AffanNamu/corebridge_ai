// ARO Video: product scenes. Moving pieces of a shop instead of words alone: a product card that tilts in 3D with
// others fanned behind it, a checkout card whose price rolls up while a cursor clicks the button, a burst of colour
// with a tick, a receipt that prints and is stamped with confetti and a spinning coin, and the brand on its colour.
//
// ARO's own designs, drawn in HTML, CSS and SVG (no images, no other company's marks): the product art is an abstract
// chrome emblem made from the product's name, the brand mark is the brand's initial. CSS-only motion, timed from the
// start of each beat, so HyperFrames seeks every frame and the same storyboard always renders the same video. Every
// text is escaped. The sound cues in sceneCues() follow the delays used here: keep them in step.

import type { Aspect, Beat, Brand, SceneKind } from './storyboard.ts';

/** What the composer hands the scenes: the look's colours, sizes and its text helpers. */
export interface SceneCtx {
  aspect: Aspect;
  w: number;
  h: number;
  colors: { bg: string; fg: string; muted: string; accent: string; alts: [string, string] };
  display: string;
  body: string;
  displayWeight: number;
  brand?: Brand;
  /** Escapes text for HTML. */
  esc: (s: string) => string;
  /** Words that rise in turn (compose.ts risingWords). */
  rise: (text: string, start: number, stagger: number) => string;
  /** An inline font size that makes `text` fit (compose.ts sized). */
  fit: (text: string, base: number, maxLines: number, full?: boolean) => string;
}

const r1 = (n: number) => Math.round(n * 100) / 100;

/** A stable number from text, so the same product always gets the same emblem and confetti. */
export function seedOf(text: string): number {
  let h = 2166136261;
  for (const c of text) h = Math.imul(h ^ c.codePointAt(0)!, 16777619) >>> 0;
  return h;
}

function rng(seed: number) {
  let s = seed || 1;
  return () => {
    s = (Math.imul(s, 1664525) + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

/** Relative luminance of a #rrggbb colour (0 dark, 1 light). */
export function luminance(hex: string): number {
  const m = hex.match(/^#?([0-9a-f]{6})$/i);
  if (!m) return 0.5;
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(m[1].slice(i, i + 2), 16) / 255)
    .map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** Text colour that reads on `hex`. */
export const onColor = (hex: string) => (luminance(hex) > 0.42 ? '#141414' : '#ffffff');

/** Card and panel sizes for each shape. */
function dims(aspect: Aspect) {
  if (aspect === '9:16') return { card: 500, panel: 960, paper: 520, coin: 170, gap: 96, head: 120 };
  if (aspect === '1:1') return { card: 350, panel: 920, paper: 360, coin: 130, gap: 40, head: 100 };
  return { card: 470, panel: 1200, paper: 480, coin: 175, gap: 40, head: 128 };
}

let uid = 0;

/** An abstract chrome emblem for a product card: rings, links, a star or an orb, chosen by the product's name. */
export function emblem(name: string): string {
  const id = `ch${++uid}`;
  const grad = `<defs><linearGradient id="${id}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#ffffff"/>` +
    `<stop offset=".28" stop-color="#c8cdd5"/><stop offset=".5" stop-color="#596170"/><stop offset=".7" stop-color="#f4f6f9"/>` +
    `<stop offset="1" stop-color="#8b94a1"/></linearGradient></defs>`;
  const metal = (shape: (stroke: string, width: number, extra?: string) => string) =>
    shape('rgba(0,0,0,.32)', 19, ' transform="translate(3 6)"') + shape(`url(#${id})`, 14) + shape('rgba(255,255,255,.55)', 2.5);
  const variant = seedOf(name) % 4;
  let art: string;
  if (variant === 0) {
    art = metal((s, w, x = '') => `<g fill="none" stroke="${s}" stroke-width="${w}"${x}>` +
      [0, 60, 120].map((a) => `<ellipse rx="62" ry="27" transform="rotate(${a})"/>`).join('') + `</g>`);
  } else if (variant === 1) {
    art = metal((s, w, x = '') => `<g fill="none" stroke="${s}" stroke-width="${w}"${x}>` +
      [[0, -34], [29.4, 17], [-29.4, 17]].map(([cx, cy]) => `<circle cx="${cx}" cy="${cy}" r="38"/>`).join('') + `</g>`);
  } else if (variant === 2) {
    const star = 'M0-82C9-9 9-9 82 0C9 9 9 9 0 82C-9 9-9 9-82 0C-9-9-9-9 0-82Z';
    art = `<path d="${star}" fill="rgba(0,0,0,.3)" transform="translate(4 7)"/><path d="${star}" fill="url(#${id})"/>` +
      `<path d="${star}" fill="none" stroke="rgba(255,255,255,.6)" stroke-width="2"/>`;
  } else {
    art = `<circle r="50" fill="rgba(0,0,0,.3)" transform="translate(4 7)"/><circle r="50" fill="url(#${id})"/>` +
      metal((s, w, x = '') => `<ellipse rx="80" ry="22" fill="none" stroke="${s}" stroke-width="${Math.round(w * 0.6)}" transform="rotate(-18)${x ? ' translate(3 6)' : ''}"/>`);
  }
  return `<svg class="emb-art" viewBox="-100 -100 200 200" aria-hidden="true">${grad}${art}</svg>`;
}

/** A product card: name on top, the emblem, a tag and a play mark at the foot. */
function card(ctx: SceneCtx, name: string, tag: string | undefined, color: string, size: number): string {
  const on = onColor(color);
  return `<div class="card" style="--c:${color};--on:${on};--cw:${size}px">` +
    `<b class="cname">${ctx.esc(name)}</b><div class="emb">${emblem(name)}</div>` +
    `<div class="cfoot"><span>${ctx.esc(tag ?? '')}</span><i class="cplay"><svg viewBox="0 0 10 10"><path d="M3.5 2.5 8 5 3.5 7.5Z" fill="${color}"/></svg></i></div>` +
    `<div class="shine"></div></div>`;
}

/** The brand mark: the brand's (or product's) initial in a rounded square. */
function mark(ctx: SceneCtx, cls: string, fill: string, ink: string): string {
  const letter = [...(ctx.brand?.name ?? '').trim()][0]?.toUpperCase() ?? '';
  return letter ? `<span class="mark ${cls}" style="background:${fill};color:${ink}">${ctx.esc(letter)}</span>` : '';
}

const SPARK = 'M0-10C1.2-1.2 1.2-1.2 10 0C1.2 1.2 1.2 1.2 0 10C-1.2 1.2-1.2 1.2-10 0C-1.2-1.2-1.2-1.2 0-10Z';
const sparkle = (x: string, y: string, size: number, delay: number, color: string) =>
  `<svg class="spark" viewBox="-10 -10 20 20" style="left:${x};top:${y};width:${size}px;height:${size}px;animation-delay:${r1(delay)}s"><path d="${SPARK}" fill="${color}"/></svg>`;

/** The hand-drawn line under a headline. */
const underline = (color: string, delay: number) =>
  `<svg class="uline" viewBox="0 0 300 24" preserveAspectRatio="none" aria-hidden="true"><path d="M4 15C70 6 170 3 296 11" pathLength="100" ` +
  `stroke="${color}" stroke-width="7" stroke-linecap="round" fill="none" style="animation-delay:${r1(delay)}s"/></svg>`;

function headline(ctx: SceneCtx, b: Beat, extra = ''): string {
  const d = dims(ctx.aspect);
  return `<div class="sc-text"><h2 class="display sc-head" style="${ctx.fit(b.text, d.head, 3)}">${ctx.rise(b.text, 0.05, 0.08)}</h2>` +
    underline(ctx.colors.accent, 0.65) + (b.sub ? `<p class="sub fade" style="animation-delay:.8s">${ctx.esc(b.sub)}</p>` : '') + extra + `</div>`;
}

/** A price as a rolling counter: each digit spins up to its value; everything else stays as written. */
export function odometer(price: string, start: number): string {
  const chars = [...price];
  const digits = chars.filter((c) => /\d/.test(c)).length;
  let k = 0;
  return chars.map((c) => {
    if (!/\d/.test(c)) return `<span class="odc">${c === ' ' ? '&nbsp;' : c.replace(/[&<>"']/g, '')}</span>`;
    const d = Number(c);
    const spins = digits - k++;
    const stack = Array.from({ length: 10 * spins + d + 1 }, (_, i) => `<i>${i % 10}</i>`).join('');
    return `<span class="od"><span class="odr" style="--to:-${10 * spins + d}em;animation-delay:${r1(start)}s;animation-duration:${r1(0.7 + spins * 0.12)}s">${stack}</span></span>`;
  }).join('');
}

/** A barcode for the receipt, the same for the same text. */
function barcode(text: string): string {
  const next = rng(seedOf(text) ^ 0x9e3779b9);
  let x = 0;
  const bars: string[] = [];
  while (x < 196) {
    const w = 1 + Math.floor(next() * 4);
    if (next() > 0.35) bars.push(`<rect x="${x}" width="${w}" height="40"/>`);
    x += w + 1 + Math.floor(next() * 2);
  }
  return `<svg class="rc-bar" viewBox="0 0 200 40" preserveAspectRatio="none" aria-hidden="true">${bars.join('')}</svg>`;
}

function confetti(ctx: SceneCtx, seed: number, at: number): string {
  const next = rng(seed);
  const palette = [ctx.colors.accent, ctx.colors.alts[0], ctx.colors.alts[1], ctx.colors.fg];
  return `<div class="confetti">` + Array.from({ length: 28 }, (_, i) => {
    const angle = next() * Math.PI * 2;
    const dist = 140 + next() * 260;
    const x = Math.round(Math.cos(angle) * dist);
    const y = Math.round(Math.sin(angle) * dist * 0.75 - 60);
    const w = 8 + Math.round(next() * 10);
    return `<i style="--x:${x}px;--y:${y}px;--r:${Math.round(next() * 720 - 360)}deg;width:${w}px;height:${Math.round(w * (0.4 + next()))}px;` +
      `background:${palette[i % palette.length]};animation-delay:${r1(at + next() * 0.08)}s"></i>`;
  }).join('') + `</div>`;
}

/** The HTML of a product scene. */
export function sceneBody(b: Beat & { kind: SceneKind }, ctx: SceneCtx): string {
  const d = dims(ctx.aspect);
  const { accent, alts, fg } = ctx.colors;
  const name = b.name ?? b.text;
  switch (b.kind) {
    case 'product': {
      const others = b.items ?? [];
      const back = (i: number, x: number, rot: number) =>
        `<div class="slot" style="transform:translate(calc(-50% + ${x}px), -46%) rotate(${rot}deg) scale(.86)">` +
        `<div class="pin" style="animation-delay:${r1(0.12 + i * 0.1)}s">${card(ctx, others[i] ?? name, b.tag, alts[i], d.card)}</div></div>`;
      return `<div class="sc-row">${headline(ctx, b)}<div class="sc-obj">` +
        `<svg class="orbit" viewBox="-100 -100 200 200" aria-hidden="true"><circle r="92" pathLength="100" stroke="${accent}"/></svg>` +
        `<div class="fan" style="--cw:${d.card}px">` + back(0, -Math.round(d.card * 0.42), -13) + back(1, Math.round(d.card * 0.42), 12) +
        `<div class="slot" style="transform:translate(-50%, -50%)"><div class="pin main" style="animation-delay:.3s"><div class="float">` +
        card(ctx, name, b.tag, accent, d.card) + `</div></div></div></div>` +
        sparkle('78%', '6%', 34, 1.0, accent) + sparkle('12%', '78%', 26, 1.25, fg) + sparkle('88%', '70%', 22, 1.45, fg) +
        `</div></div>`;
    }
    case 'checkout': {
      const on = onColor(fg);
      return `<div class="sc-center"><div class="ckz"><div class="ck">` +
        `<div class="ck-card">${card(ctx, name, b.tag, accent, Math.round(d.panel * 0.34))}</div>` +
        `<div class="ck-info"><div class="ck-top">${mark(ctx, 'sm', accent, onColor(accent))}` +
        `<svg class="lock" viewBox="0 0 16 16"><path d="M4 7V5a4 4 0 0 1 8 0v2h1v8H3V7Zm2 0h4V5a2 2 0 0 0-4 0Z" fill="${fg}"/></svg></div>` +
        `<div class="display ck-name">${ctx.esc(name)}</div>` + (b.tag ? `<div class="ck-tag">${ctx.esc(b.tag)}</div>` : '') +
        (b.price ? `<div class="ck-price">${odometer(b.price, 0.5)}</div>` : '') +
        `<div class="ck-btn" style="background:${fg};color:${on}"><span>${ctx.esc(b.action ?? 'Buy now')}</span>` +
        arrow() +
        `<i class="ripple"></i><div class="cur"><svg class="curp" viewBox="0 0 24 24"><path d="M3 2 20 12l-7.5 1.5L9 21Z" fill="#fff" stroke="#111" stroke-width="1.6" stroke-linejoin="round"/></svg></div>` +
        `</div></div></div></div></div>`;
    }
    case 'success':
      return `<div class="sc-center ok"><div class="okmark">` +
        `<svg class="rays" viewBox="-250 -250 500 500" aria-hidden="true">` +
        Array.from({ length: 12 }, (_, i) => `<line y1="-160" y2="-215" transform="rotate(${i * 30})" stroke="${onColor(accent)}" stroke-width="11" stroke-linecap="round"/>`).join('') +
        `</svg><i class="ring" style="border-color:${onColor(accent)}"></i><div class="disc" style="background:${onColor(accent)}">` +
        `<svg viewBox="0 0 100 100"><path d="M27 52 44 68 74 34" pathLength="100" stroke="${accent}" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" fill="none"/></svg>` +
        `</div></div><h2 class="display ok-text" style="color:${onColor(accent)};${ctx.fit(b.text, Math.round(d.head * 0.8), 1, true)}">${ctx.rise(b.text, 0.35, 0.08)}</h2></div>`;
    case 'receipt': {
      const chip = `<div class="chip fade" style="animation-delay:1.7s"><i style="background:#3ccf6e"></i>${ctx.esc(b.price ? `+${b.price}` : b.action ?? 'Paid')}</div>`;
      const title = ctx.brand?.name ?? name;
      const letter = [...title][0]?.toUpperCase() ?? '';
      return `<div class="sc-row">${headline(ctx, b, chip)}<div class="sc-obj rc" style="--pw:${d.paper}px">` +
        `<div class="printer"><i></i></div><div class="paperclip"><div class="paper">` +
        mark(ctx, 'xs', accent, onColor(accent)) + `<div class="rc-title">${ctx.esc(title)}</div>` +
        `<div class="rc-line"><span>${ctx.esc(name)}</span><b>${ctx.esc(b.price ?? '')}</b></div>` +
        (b.tag ? `<div class="rc-tag">${ctx.esc(b.tag)}</div>` : '') + barcode(`${title}${name}`) + `<div class="zig"></div></div></div>` +
        `<div class="stamp" style="background:${accent};color:${onColor(accent)}"><svg viewBox="0 0 12 12"><path d="M2.5 6.2 5 8.6 9.6 3.6" stroke="currentColor" stroke-width="1.8" fill="none" stroke-linecap="round"/></svg>${ctx.esc(b.action ?? 'Paid')}</div>` +
        confetti(ctx, seedOf(name), 1.5) +
        `<div class="coin" style="--coin:${d.coin}px"><div class="coin-spin" style="background:radial-gradient(circle at 35% 30%, color-mix(in srgb, ${accent} 70%, #fff), ${accent} 60%);color:${onColor(accent)}">` +
        `<span>${ctx.esc(letter)}</span></div></div>` +
        `</div></div>`;
    }
  }
}

/** The same words, ignoring case, spaces and a leading "www." or "https://" (the site is not shown twice). */
const sameText = (a: string, b?: string) => {
  const n = (x: string) => x.toLowerCase().replace(/^(https?:\/\/)?(www\.)?/, '').replace(/[\s/]+$/g, '').replace(/\s+/g, ' ');
  return !!b && n(a) === n(b);
};

/** A small north-east arrow in the text colour (buttons). */
const arrow = () => `<svg viewBox="0 0 12 12"><path d="M3 9 9 3M4 3h5v5" stroke="currentColor" stroke-width="1.6" fill="none"/></svg>`;

/** The end beat's call to action when it is short and not just the brand's name or website again, else ''. */
export function brandCta(b: Beat, brand: Brand): string {
  const text = (b.text ?? '').trim();
  if (!text || text.split(/\s+/).length > 4 || sameText(text, brand.name) || sameText(text, brand.site)) return '';
  return text;
}

/** The end scene of a product video: the brand's mark, name and website on its colour. */
export function brandEnd(b: Beat, ctx: SceneCtx): string {
  const { accent } = ctx.colors;
  const ink = onColor(accent);
  const brand = ctx.brand!;
  const d = dims(ctx.aspect);
  const cta = brandCta(b, brand);
  return `<div class="sc-center brand"><div class="br-row">${mark(ctx, 'lg', ink, accent)}` +
    `<h2 class="display br-name" style="color:${ink};${ctx.fit(brand.name, Math.round(d.head * 1.25), 1, true)}">${ctx.esc(brand.name)}</h2></div>` +
    // The call to action ("Order today") as a button in the brand's colours, then the website under it.
    (cta ? `<p class="sub br-cta" style="background:${ink};color:${accent}"><span>${ctx.esc(cta)}</span>${arrow()}</p>` : '') +
    (brand.site ? `<p class="sub br-site fade" style="color:${ink};animation-delay:${cta ? '1.15s' : '.75s'}">${ctx.esc(brand.site)}</p>` : '') +
    (b.sub && !sameText(b.sub, brand.site) ? `<p class="sub br-sub fade" style="color:${ink};animation-delay:.9s">${ctx.esc(b.sub)}</p>` : '') +
    `</div>`;
}

/** The background of a beat that fills the frame with the accent colour, or ''. */
export function sceneBackground(b: Beat, ctx: { brand?: Brand; accent: string }): string {
  return b.kind === 'success' || (b.kind === 'end' && ctx.brand) ? ctx.accent : '';
}

/** The CSS of the product scenes, sized for the shape. */
export function sceneCss(ctx: Pick<SceneCtx, 'aspect' | 'colors' | 'display' | 'body' | 'displayWeight'>): string {
  const d = dims(ctx.aspect);
  const wide = ctx.aspect === '16:9';
  const { bg, fg, muted } = ctx.colors;
  const light = luminance(bg) > 0.4;
  const surface = light ? '#ffffff' : `color-mix(in srgb, ${fg} 9%, ${bg})`;
  const ease = 'cubic-bezier(.16,1,.3,1)';
  return `
  .sc-row { width: 100%; display: ${wide ? 'grid' : 'flex'}; ${wide ? 'grid-template-columns: minmax(0, 1fr) minmax(0, 1fr);' : 'flex-direction: column;'}
    align-items: center; gap: ${d.gap}px; ${wide ? '' : 'text-align: center;'} }
  .sc-text { display: flex; flex-direction: column; align-items: ${wide ? 'flex-start' : 'center'}; gap: 18px; }
  .sc-head { font-size: ${d.head}px; line-height: 1.02; }
  .uline { width: ${wide ? 340 : 380}px; height: 24px; margin-top: -6px; overflow: visible; }
  .uline path { stroke-dasharray: 100; animation: draw .6s ${ease} both; }
  @keyframes draw { from { stroke-dashoffset: 100; } to { stroke-dashoffset: 0; } }
  .sc-obj { position: relative; width: 100%; display: grid; place-items: center; }
  .sc-center { display: flex; flex-direction: column; align-items: center; justify-content: center; gap: 48px; margin: 0 auto; }
  .fan { position: relative; width: min(calc(var(--cw) * 2), 100%); height: calc(var(--cw) * 1.55); perspective: 1600px; }
  .slot { position: absolute; left: 50%; top: 50%; }
  .pin { animation: cardin 1s ${ease} both; transform-style: preserve-3d; }
  @keyframes cardin { from { opacity: 0; transform: translateY(70%) rotateX(38deg) rotateZ(-10deg) scale(.78); } to { opacity: 1; transform: none; } }
  .float { animation: tilt 3.4s ease-in-out 1.2s infinite alternate both; transform-style: preserve-3d; }
  @keyframes tilt { from { transform: rotateY(-13deg) rotateX(7deg); } to { transform: rotateY(12deg) rotateX(-5deg) translateY(-12px); } }
  .card { position: relative; width: var(--cw); height: calc(var(--cw) * 1.32); box-sizing: border-box; padding: calc(var(--cw) * .075);
    border-radius: calc(var(--cw) * .055); color: var(--on); display: flex; flex-direction: column; overflow: hidden;
    background: linear-gradient(155deg, color-mix(in srgb, var(--c) 80%, #fff) 0%, var(--c) 42%, color-mix(in srgb, var(--c) 82%, #000) 100%);
    box-shadow: 0 calc(var(--cw) * .09) calc(var(--cw) * .17) rgba(0,0,0,.26), inset 0 1px 0 rgba(255,255,255,.35); }
  .cname { font-family: ${ctx.display}; font-weight: 700; font-size: calc(var(--cw) * .135); line-height: 1; letter-spacing: -0.02em;
    white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .emb { flex: 1; display: grid; place-items: center; min-height: 0; }
  .emb-art { width: 82%; height: auto; overflow: visible; animation: spin 7s linear both; }
  @keyframes spin { from { transform: rotate(-18deg); } to { transform: rotate(26deg); } }
  .cfoot { display: flex; justify-content: space-between; align-items: center; padding-top: calc(var(--cw) * .04);
    border-top: 2px solid color-mix(in srgb, var(--on) 35%, transparent); font-size: calc(var(--cw) * .055); font-family: ${ctx.body}; }
  .cplay { width: calc(var(--cw) * .085); height: calc(var(--cw) * .085); border-radius: 50%; background: var(--on); display: grid; place-items: center; }
  .cplay svg { width: 60%; }
  .shine { position: absolute; inset: 0; background: linear-gradient(115deg, transparent 38%, rgba(255,255,255,.38) 47%, transparent 56%);
    background-size: 260% 100%; animation: sheen 1.5s ease-in-out 1s both; pointer-events: none; }
  @keyframes sheen { from { background-position: 130% 0; } to { background-position: -40% 0; } }
  .orbit { position: absolute; width: calc(${d.card}px * 2.3); left: 50%; top: 50%; translate: -50% -50%; overflow: visible; }
  .orbit circle { fill: none; stroke-width: .8; stroke-dasharray: 20 80; animation: orbit 5s linear both; transform-origin: center; }
  @keyframes orbit { from { transform: rotate(-40deg); opacity: 0; } 10% { opacity: .9; } to { transform: rotate(130deg); opacity: .9; } }
  .spark { position: absolute; animation: twinkle 1.6s ${ease} both; }
  @keyframes twinkle { 0% { transform: scale(0) rotate(0); } 45% { transform: scale(1.15) rotate(40deg); } 100% { transform: scale(.75) rotate(90deg); } }
  .ckz { animation: push 1.6s ease-in-out 2s both; }
  @keyframes push { from { transform: scale(1); } to { transform: scale(1.1); } }
  .ck { width: ${d.panel}px; box-sizing: border-box; display: flex; gap: ${Math.round(d.panel * 0.05)}px; align-items: center;
    padding: ${Math.round(d.panel * 0.045)}px; border-radius: ${Math.round(d.panel * 0.045)}px; background: ${surface};
    box-shadow: 0 30px 80px rgba(0,0,0,.14), 0 2px 0 rgba(0,0,0,.03); animation: panelin .8s ${ease} both; }
  @keyframes panelin { from { opacity: 0; transform: translateY(60px) scale(.9); } to { opacity: 1; transform: none; } }
  .ck-card .card { box-shadow: 0 14px 30px rgba(0,0,0,.18); }
  .ck-info { flex: 1; min-width: 0; display: flex; flex-direction: column; gap: 10px; text-align: left; }
  .ck-top { display: flex; justify-content: space-between; align-items: center; min-height: ${Math.round(d.panel * 0.046)}px; }
  .lock { width: ${Math.round(d.panel * 0.026)}px; opacity: .8; margin-left: auto; }
  .ck-name { font-size: ${Math.round(d.panel * 0.075)}px; line-height: 1; color: ${fg}; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
  .ck-tag { font-size: ${Math.round(d.panel * 0.032)}px; color: ${muted}; }
  .ck-price { font-family: ${ctx.display}; font-weight: ${ctx.displayWeight}; font-size: ${Math.round(d.panel * 0.06)}px; color: ${fg};
    display: flex; line-height: 1; margin: 8px 0 6px; font-variant-numeric: tabular-nums; }
  .od { display: inline-block; height: 1em; overflow: hidden; }
  .odr { display: flex; flex-direction: column; animation-name: roll; animation-timing-function: cubic-bezier(.2,.75,.25,1); animation-fill-mode: both; }
  .odr i { font-style: normal; height: 1em; line-height: 1; }
  @keyframes roll { from { transform: translateY(0); } to { transform: translateY(var(--to)); } }
  .ck-btn { position: relative; align-self: flex-start; display: flex; align-items: center; gap: .4em; padding: .55em 1.05em;
    border-radius: 999px; font-weight: 600; font-size: ${Math.round(d.panel * 0.03)}px; animation: btnin .6s ${ease} 1s both, press .3s ease-out 1.95s both; }
  .ck-btn svg { width: .8em; }
  @keyframes btnin { from { opacity: 0; transform: scale(.6); } to { opacity: 1; transform: none; } }
  @keyframes press { 0% { transform: scale(1); } 40% { transform: scale(.93); } 100% { transform: scale(1); } }
  .ripple { position: absolute; left: 70%; top: 60%; width: 40px; height: 40px; margin: -20px; border-radius: 50%;
    background: rgba(255,255,255,.45); animation: ripple .7s ease-out 1.98s both; }
  @keyframes ripple { from { transform: scale(0); opacity: .9; } to { transform: scale(6); opacity: 0; } }
  .cur { position: absolute; left: 70%; top: 58%; width: ${Math.round(d.panel * 0.055)}px; animation: curin .75s cubic-bezier(.3,.7,.2,1) 1.15s both; }
  @keyframes curin { from { opacity: 0; transform: translate(240px, 170px); } to { opacity: 1; transform: none; } }
  .curp { width: 100%; filter: drop-shadow(0 4px 6px rgba(0,0,0,.25)); animation: curpress .3s ease-out 1.92s both; }
  @keyframes curpress { 0% { transform: scale(1); } 40% { transform: scale(.82); } 100% { transform: scale(1); } }
  .mark { display: inline-grid; place-items: center; font-family: ${ctx.display}; font-weight: 800; border-radius: 24%; line-height: 1; flex: none; }
  .mark.xs { width: calc(var(--pw) * .11); height: calc(var(--pw) * .11); font-size: calc(var(--pw) * .066); }
  .mark.sm { width: ${Math.round(d.panel * 0.046)}px; height: ${Math.round(d.panel * 0.046)}px; font-size: ${Math.round(d.panel * 0.028)}px; }
  .mark.lg { width: ${Math.round(d.head * 1.1)}px; height: ${Math.round(d.head * 1.1)}px; font-size: ${Math.round(d.head * 0.72)}px;
    animation: markin .8s ${ease} .1s both; }
  @keyframes markin { from { opacity: 0; transform: scale(.2) rotate(-80deg); } to { opacity: 1; transform: none; } }
  .ok { gap: 40px; }
  .okmark { position: relative; width: 460px; height: 460px; display: grid; place-items: center; }
  .rays { position: absolute; inset: 0; width: 100%; animation: rays .9s ${ease} .2s both; }
  @keyframes rays { 0% { opacity: 0; transform: scale(.6); } 50% { opacity: 1; } 100% { opacity: 1; transform: scale(1.04) rotate(8deg); } }
  .ring { position: absolute; width: 270px; height: 270px; border-radius: 50%; border: 6px solid; animation: ringp 1s ease-out .15s both; }
  @keyframes ringp { from { transform: scale(.7); opacity: 1; } to { transform: scale(1.22); opacity: .55; } }
  .disc { width: 230px; height: 230px; border-radius: 50%; display: grid; place-items: center; animation: pop .55s ${ease} both; }
  .disc svg { width: 64%; }
  .disc path { stroke-dasharray: 100; animation: draw .45s ${ease} .28s both; }
  .ok-text { text-align: center; }
  .chip { display: inline-flex; align-items: center; gap: 12px; padding: 12px 22px; border-radius: 999px; background: ${surface};
    box-shadow: 0 8px 24px rgba(0,0,0,.08); font-weight: 600; font-size: ${Math.round(d.head * 0.3)}px; color: ${fg}; font-variant-numeric: tabular-nums; }
  .chip i { width: 18px; height: 18px; border-radius: 50%; }
  .rc { width: calc(var(--pw) * 1.2); }
  .printer { position: relative; z-index: 2; width: calc(var(--pw) * 1.18); height: calc(var(--pw) * .13); border-radius: calc(var(--pw) * .04);
    background: color-mix(in srgb, ${fg} 6%, ${surface}); box-shadow: 0 12px 30px rgba(0,0,0,.12); animation: fade .5s ${ease} both; }
  .printer::after { content: ''; position: absolute; left: 7%; right: 7%; bottom: 22%; height: 12%; border-radius: 3px; background: color-mix(in srgb, ${fg} 70%, transparent); }
  .printer i { position: absolute; left: 6%; top: 22%; width: 7%; height: 12%; border-radius: 3px; background: #ff6b5a; }
  .paperclip { width: var(--pw); margin-top: calc(var(--pw) * -.035); overflow: hidden; padding: 0 calc(var(--pw) * .03) calc(var(--pw) * .08); }
  .paper { position: relative; box-sizing: border-box; width: var(--pw); padding: calc(var(--pw) * .1) calc(var(--pw) * .08) calc(var(--pw) * .08); background: ${surface}; color: #1a1a1a;
    display: flex; flex-direction: column; align-items: center; gap: calc(var(--pw) * .03); box-shadow: 0 16px 30px rgba(0,0,0,.12);
    animation: printout 1.1s cubic-bezier(.45,.05,.3,1) .25s both; font-family: ${ctx.body}; }
  @keyframes printout { from { transform: translateY(-101%); } to { transform: none; } }
  .rc-title { font-family: ${ctx.display}; font-weight: 700; font-size: calc(var(--pw) * .085); }
  .rc-line { width: 100%; display: flex; justify-content: space-between; gap: 16px; font-size: calc(var(--pw) * .062); padding-top: calc(var(--pw) * .035);
    border-top: 2px dashed rgba(0,0,0,.15); }
  .rc-line span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
  .rc-tag { width: 100%; font-size: calc(var(--pw) * .046); color: #6b6b6b; margin-top: -.3em; }
  .rc-bar { width: 100%; height: calc(var(--pw) * .16); margin-top: calc(var(--pw) * .2); fill: #1a1a1a; }
  .zig { position: absolute; left: 0; right: 0; bottom: -14px; height: 14px; background: ${surface};
    clip-path: polygon(0 0, 100% 0, 100% 0, 97% 100%, 94% 0, 91% 100%, 88% 0, 85% 100%, 82% 0, 79% 100%, 76% 0, 73% 100%, 70% 0, 67% 100%, 64% 0, 61% 100%, 58% 0, 55% 100%, 52% 0, 49% 100%, 46% 0, 43% 100%, 40% 0, 37% 100%, 34% 0, 31% 100%, 28% 0, 25% 100%, 22% 0, 19% 100%, 16% 0, 13% 100%, 10% 0, 7% 100%, 4% 0, 1% 100%, 0 0); }
  .stamp { position: absolute; left: 50%; top: 56%; z-index: 3; display: flex; align-items: center; gap: .25em; padding: .3em .7em;
    border-radius: 999px; font-weight: 800; font-size: calc(var(--pw) * .095); letter-spacing: .04em; text-transform: uppercase; white-space: nowrap;
    box-shadow: 0 10px 24px rgba(0,0,0,.2); animation: stampin .45s cubic-bezier(.2,1.4,.4,1) 1.45s both; translate: -50% 0; rotate: -6deg; }
  .stamp svg { width: .9em; }
  @keyframes stampin { from { opacity: 0; transform: scale(2.3); } to { opacity: 1; transform: none; } }
  .confetti { position: absolute; left: 50%; top: 62%; z-index: 4; }
  .confetti i { position: absolute; border-radius: 2px; animation: burst 1.5s cubic-bezier(.12,.7,.3,1) both; opacity: 0; }
  @keyframes burst { 0% { opacity: 1; transform: translate(0,0) rotate(0) scale(.4); } 55% { opacity: 1; transform: translate(var(--x), var(--y)) rotate(calc(var(--r) * .6)) scale(1); }
    100% { opacity: 0; transform: translate(var(--x), calc(var(--y) + 170px)) rotate(var(--r)) scale(1); } }
  .coin { position: absolute; z-index: 5; left: -${Math.round(d.coin * 0.55)}px; bottom: ${Math.round(d.coin * 0.6)}px; width: var(--coin); height: var(--coin);
    perspective: 800px; animation: coinin 1s ${ease} 2s both; }
  @keyframes coinin { from { opacity: 0; transform: translate(${wide ? 420 : 260}px, -260px) scale(.4); } to { opacity: 1; transform: none; } }
  .coin-spin { width: 100%; height: 100%; border-radius: 50%; display: grid; place-items: center; font-family: ${ctx.display}; font-weight: 800;
    font-size: calc(var(--coin) * .46); box-shadow: inset 0 0 0 calc(var(--coin) * .055) #dfe3e8, inset 0 0 0 calc(var(--coin) * .075) #8e97a3,
    0 14px 26px rgba(0,0,0,.25); animation: flip 1.2s cubic-bezier(.2,.7,.25,1) 2s both; }
  @keyframes flip { from { transform: rotateY(900deg); } to { transform: rotateY(0); } }
  .brand { gap: 30px; }
  .br-row { display: flex; align-items: center; gap: ${Math.round(d.head * 0.35)}px; }
  .br-name { line-height: 1; animation: wipe .8s ${ease} .35s both; }
  @keyframes wipe { from { clip-path: inset(0 100% 0 0); transform: translateX(-30px); } to { clip-path: inset(0 0 0 0); transform: none; } }
  .br-site, .br-sub { margin: 0; opacity: .9; }
  .br-cta { margin: 6px 0 0; display: flex; align-items: center; gap: .45em; padding: .5em 1.1em; border-radius: 999px;
    font-weight: 600; line-height: 1.1; animation: btnin .5s ${ease} .95s both; }
  .br-cta svg { width: .75em; height: .75em; }
  `;
}

/** Sound cues for a product scene, timed to the motion above (seconds from the beat's start). */
export function sceneCues(b: Beat, add: (kind: 'whoosh' | 'pop' | 'tick' | 'riser' | 'chime' | 'stamp' | 'hit', at: number, gain: number) => void) {
  switch (b.kind) {
    case 'product':
      add('pop', 0.42, 0.7);
      add('tick', 1.05, 0.35);
      break;
    case 'checkout':
      if (b.price) add('tick', 0.55, 0.45);
      add('pop', 1.02, 0.6);
      add('tick', 1.95, 0.8);
      break;
    case 'success':
      add('hit', 0.05, 0.75);
      add('chime', 0.3, 0.7);
      break;
    case 'receipt':
      add('tick', 0.35, 0.4);
      add('tick', 0.7, 0.4);
      add('tick', 1.05, 0.4);
      add('stamp', 1.5, 0.85);
      add('pop', 2.05, 0.6);
      add('chime', 2.6, 0.5);
      break;
  }
}
