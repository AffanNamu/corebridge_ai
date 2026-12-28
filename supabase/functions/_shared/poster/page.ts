// A poster as one page of HTML (docs/POSTERS.md): the picture (art.ts), the words, and a small program that fits every word to its
// place. After the program has run, `window.poster` says what does not fit. The machine that photographs the page (runner.py)
// also measures how readable each line is on the picture that is really behind it.

import { art, type Colours, contrast, dark, mark, mix } from './art.ts';
import { coloursOf, FORMATS, type PosterSpec, TYPES } from './spec.ts';

const esc = (s: string) => s.normalize('NFC').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufeff\u{10d00}-\u{10d3f}\u{1e900}-\u{1e95f}]/u;

/** Runs in the page: the user's photo fills its place, with every face whole and in the middle of it. The machine that draws has found
 * the faces (window.aroFaces: left, top, right, bottom, 0 to 1). `clear`: the point beyond which the photo fades into the page. When they don't fit, the whole photo is shown on a blurred copy. */
export const PLACE = `((middle, high, clear) => {
  const shot = document.querySelector('.shot'); if (!shot) return;
  const box = shot.parentElement, W = box.clientWidth, H = box.clientHeight, w = shot.naturalWidth || W, h = shot.naturalHeight || H;
  // Hair and chin belong to a face, and some air.
  const F = (window.aroFaces || []).map(([l, t, r, b]) => { const x = (r - l) * 0.3, y = (b - t) * 0.4; return [Math.max(0, l - x), Math.max(0, t - y), Math.min(1, r + x), Math.min(1, b + y * 0.6)]; });
  const around = (l) => [0, 1, 2, 3].map((i) => (i < 2 ? Math.min : Math.max)(...l.map((f) => f[i])));
  let s = Math.max(W / w, H / h), at = middle, all = null;
  if (F.length) {
    const bare = around(window.aroFaces);
    all = around(F);
    at = [(all[0] + all[2]) / 2, (all[1] + all[3]) / 2];
    // A little air less is better than a blurred edge: the whole photo only when a face itself would be cut.
    if ((bare[2] - bare[0]) * w * s > W * 0.98 || (bare[3] - bare[1]) * h * s > H * 0.96) s = Math.max(Math.min(s, W / ((all[2] - all[0]) * w), H * 0.92 / ((all[3] - all[1]) * h)), Math.min(W / w, H / h));
    else if ((all[2] - all[0]) * w * s > W || (all[3] - all[1]) * h * s > H) all = bare;
  }
  const put = (size, room, a, to, lo, hi) => { if (size <= room) return (room - size) / 2; let o = Math.min(0, Math.max(room - size, to - a * size)); if (lo !== null) { o = Math.max(o, -lo * size); o = Math.min(o, room - hi * size); o = Math.min(0, Math.max(room - size, o)); } return o; };
  const x = put(w * s, W, at[0], W / 2, all && all[0], all && all[2]), y = put(h * s, H, at[1], H * high, all && all[1], all && all[3]);
  shot.style.cssText = 'position:absolute;left:' + x + 'px;top:' + y + 'px;width:' + w * s + 'px;height:' + h * s + 'px';
  if (w * s >= W - 1 && h * s >= H - 1) document.querySelector('.back').remove();
  const o = box.getBoundingClientRect();
  window.photo = { scale: s, clear, faces: (window.aroFaces || []).map(([l, t, r, b]) => ({ l: o.left + x + l * w * s, t: o.top + y + t * h * s, r: o.left + x + r * w * s, b: o.top + y + b * h * s })), box: { l: o.left, t: o.top, r: o.right, b: o.bottom } };
})`;

/** Runs in the page: letters as large as their place allows, never wider or taller, and a list of what still does not fit. */
export const FIT = `(() => {
  const all = (q) => [...document.querySelectorAll(q)], root = document.querySelector('.page'), page = root.getBoundingClientRect();
  const size = (e, v) => { e.style.fontSize = v + 'px'; };
  const over = (e) => { const b = e.parentElement; return e.scrollWidth > e.clientWidth + 1 || e.getBoundingClientRect().height > parseFloat(e.dataset.high) + 1; };
  const lines = (e) => { const r = document.createRange(); r.selectNodeContents(e); return new Set([...r.getClientRects()].map((x) => Math.round(x.top / 4))).size; };
  const fit = (e) => {
    let lo = parseFloat(e.dataset.min), hi = parseFloat(e.dataset.max);
    size(e, hi); if (!over(e)) return;
    while (hi - lo > 0.5) { const m = (lo + hi) / 2; size(e, m); over(e) ? hi = m : lo = m; }
    size(e, lo);
  };
  all('[data-max]').forEach(fit);
  // The words together may not be taller than their area: everything but the title gives way first, then the title.
  const box = document.querySelector('.words'), bs = getComputedStyle(box), high = () => { const b = box.getBoundingClientRect(), k = [...box.children].filter((x) => x.offsetHeight).map((x) => x.getBoundingClientRect()); return Math.max(Math.max(...k.map((x) => x.bottom)) - (b.bottom - parseFloat(bs.paddingBottom)), b.top + parseFloat(bs.paddingTop) - Math.min(...k.map((x) => x.top))); };
  let t = 1; while (high() > 1 && t > 0.72) { t -= 0.02; box.style.setProperty('--k', t); }
  const title = document.querySelector('.title'); let n = 0;
  while (high() > 1 && n++ < 60) { const s = parseFloat(getComputedStyle(title).fontSize); if (s < parseFloat(title.dataset.min)) break; size(title, s * 0.97); }
  const faults = [], M = Math.min(page.width, page.height);
  // The letters themselves: a line reserves more room above and below them than they use.
  const top = (x) => x.top + x.height * 0.2, end = (x) => x.bottom - x.height * 0.12;
  const seen = all('[data-word]').map((e) => { const r = document.createRange(); r.selectNodeContents(e); const q = [...r.getClientRects()].filter((x) => x.width > 1); return { e, name: e.dataset.word, size: parseFloat(getComputedStyle(e).fontSize), box: { l: Math.min(...q.map((x) => x.left)), t: Math.min(...q.map(top)), r: Math.max(...q.map((x) => x.right)), b: Math.max(...q.map(end)) } }; });
  for (const a of seen) {
    const edge = M * 0.03;
    if (a.box.l < edge - 1 || a.box.t < edge - 1 || a.box.r > page.width - edge + 1 || a.box.b > page.height - edge + 1) faults.push(a.name + ' comes too close to the edge');
    if (a.e.scrollWidth > a.e.clientWidth + 2) faults.push(a.name + ' is too long for its place');
    if (a.size < M * 0.0135) faults.push(a.name + ' is too small to read');
  }
  for (let i = 0; i < seen.length; i++) for (let j = i + 1; j < seen.length; j++) {
    const a = seen[i].box, b = seen[j].box, w = Math.min(a.r, b.r) - Math.max(a.l, b.l), h = Math.min(a.b, b.b) - Math.max(a.t, b.t), s = Math.min(seen[i].size, seen[j].size);
    if (w > 2 && h > s * 0.2) faults.push(seen[i].name + ' and ' + seen[j].name + ' lie on top of each other');
  }
  const P = window.photo, panel = document.querySelector('.panel'), covers = [...seen.map((x) => x.box), ...[...document.querySelectorAll('.logo'), ...(panel ? [panel] : [])].map((e) => e.getBoundingClientRect()).map((b) => ({ l: b.left, t: b.top, r: b.right, b: b.bottom }))];
  for (const f of P ? P.faces : []) {
    const size = (f.r - f.l) * (f.b - f.t), on = (b) => Math.max(0, Math.min(f.r, b.r) - Math.max(f.l, b.l)) * Math.max(0, Math.min(f.b, b.b) - Math.max(f.t, b.t)) / size;
    if (on(P.box) < 0.95) faults.push('The page cuts off a face');
    if (P.clear && (P.clear[0] ? f.l < P.clear[0] : f.b > P.clear[1])) faults.push('The words cover a face');
    if (covers.some((b) => on(b) > 0.03)) faults.push('The words cover a face');
  }
  if (high() > 2) faults.push('there are more words than the page has room for');
  window.poster = { faults: [...new Set(faults)], words: seen.map(({ name, size, box }) => ({ name, size: Math.round(size * 10) / 10, box })), title: { size: parseFloat(getComputedStyle(title).fontSize), lines: lines(title) } };
})()`;

/** The colour of words on a coloured shape. */
const on = (c: string, a: string, b: string) => (contrast(c, a) >= contrast(c, b) ? a : b);

export function posterPage(spec: PosterSpec, seed: string): string {
  const { width: w, height: h } = FORMATS[spec.format], c = coloursOf(spec), t = TYPES[spec.type], M = Math.min(w, h), wide = w > h * 1.2;
  const pad = Math.round(M * 0.066), all = [spec.title, spec.over, spec.line, spec.action, spec.by, ...spec.facts.map((x) => x.value)].join(' ');
  const rtl = RTL.test(spec.title), layout = spec.layout, tall = h / w > 1.6, cover = spec.format === 'book' || spec.format === 'album';
  // Letters with marks that no single character has (Yoruba ọ́), and the hooked letters of Hausa and Fulfulde: the fonts above put
  // the marks in the wrong place or don't have the letters. Noto was made for them.
  const marked = /[\u0300-\u036f\u0181\u018a\u0198\u01b3\u01b4\u0199\u0253\u0257\u0272\u019d\u014a\u014b]/.test(all.normalize('NFC'));
  const noto = t.title === 'Fraunces' || t.title === 'EB Garamond' ? 'Noto Serif' : 'Noto Sans';
  const face = (x: string) => `${marked ? '' : `'${x}',`}'${noto}','Noto Sans','Noto Sans Arabic','Noto Sans Adlam','Noto Sans Ethiopic','Noto Sans CJK SC','Noto Color Emoji',sans-serif`;
  const upper = t.upper && !rtl, letters = [...spec.title].length, longest = Math.max(...spec.title.split(/\s+/).map((x) => [...x].length));
  // Where the picture is, and where the words are.
  const share = layout === 'split' ? (wide ? 0.5 : spec.facts.length > 4 || tall ? 0.46 : spec.facts.length > 2 ? 0.52 : 0.58) : 1;
  const photo = spec.photo, pic = layout === 'split' ? (wide ? [Math.round(w * share), h] : [w, Math.round(h * share)]) : photo && layout === 'full' ? (wide ? [Math.round(w * 0.72), h] : [w, Math.round(h * 0.8)]) : [w, h];
  const area = layout === 'split' ? (wide ? [w - pic[0], h] : [w, h - pic[1]]) : layout === 'frame' ? [Math.round(w * (wide ? 0.52 : 0.76)), Math.round(h * (tall ? 0.5 : cover || !wide ? 0.6 : 0.74))] : [w, h];
  const inner = [area[0] - pad * 2, area[1] - pad * 2], high = layout === 'split' ? inner[1] * 0.5 : layout === 'frame' ? inner[1] * 0.56 : layout === 'giant' ? h * 0.6 : h * (wide ? 0.42 : photo ? 0.25 : 0.33);
  const max = layout === 'giant' ? h * 0.6 : Math.min(M * (letters < 14 ? 0.3 : 0.2), high), wideT = layout === 'full' && wide ? (photo ? 0.6 : 0.66) : 1;
  const title = `<h1 class="title" data-word="The title" data-min="${f1(M * 0.036)}" data-max="${f1(max)}" data-high="${f1(high)}">${esc(spec.title)}</h1>`;
  const p = (k: string, name: string, v?: string) => (v ? `<p class="${k}" data-word="${name}">${esc(v)}</p>` : '');
  const facts = spec.facts.length ? `<dl class="facts n${spec.facts.length}">${spec.facts.map((x, i) => `<div>${x.label ? `<dt data-word="Heading ${i + 1}">${esc(x.label)}</dt>` : ''}<dd data-word="Line ${i + 1}">${esc(x.value)}</dd></div>`).join('')}</dl>` : '';
  const foot = spec.action || spec.by ? `<div class="foot">${p('action', 'The invitation', spec.action)}${p('by', cover ? 'The name' : 'The small print', spec.by)}</div>` : '';
  const giant = layout === 'giant' ? `<svg class="behind" width="0" height="0"></svg>` : '';
  const picture = !photo ? art(spec.art, pic[0], pic[1], c, `${seed}:${spec.art}`)
    : layout === 'giant' ? `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><image href="photo.jpg" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice"/></svg>`
    : `<img class="back" src="photo.jpg" alt=""><img class="shot" src="photo.jpg" alt="">`;
  const sign = spec.logo ? `<div class="logo"><img src="logo.png" alt=""></div>` : spec.mark ? mark(spec.mark, contrast(c.accent, c.ground) >= 3 ? c.accent : c.ink, M * (layout === 'frame' ? 0.062 : 0.074)) : '';
  const night = dark(c.ground), quiet = mix(c.ink, c.ground, 0.24), panel = layout === 'frame' ? c.ground : null;
  const scrim = layout !== 'full' ? '' : `<div class="scrim"></div>`;
  const body = layout === 'full'
    ? `<div class="top">${photo ? '' : p('over', 'The line above', spec.over)}</div><div class="low">${sign}${photo ? p('over', 'The line above', spec.over) : ''}${title}${p('line', 'The sentence', spec.line)}${facts}${foot}</div>`
    : `${sign}${p('over', 'The line above', spec.over)}${title}${p('line', 'The sentence', spec.line)}${layout === 'split' ? '<i class="push"></i>' : ''}${facts}${foot}`;
  return `<!doctype html><html lang="und"><head><meta charset="utf-8"><title>${esc(spec.title)}</title><style>
@page{margin:0}*{box-sizing:border-box;margin:0;padding:0}html,body{background:${c.ground}}
.page{position:relative;width:${w}px;height:${h}px;overflow:hidden;background:${c.ground};color:${c.ink};font-family:${face(t.text)};-webkit-print-color-adjust:exact;print-color-adjust:exact;text-rendering:geometricPrecision;font-kerning:normal}
.pic{position:absolute;${photo && layout === 'full' && wide ? 'right:0' : 'left:0'};top:0;width:${pic[0]}px;height:${pic[1]}px;overflow:hidden}.art{display:block}
.words{--k:1;position:absolute;display:flex;flex-direction:column;${layout === 'split' ? (wide ? `right:0;top:0;` : `left:0;bottom:0;`) : layout === 'frame' ? `left:${Math.round((w - area[0]) / 2)}px;top:${Math.round((h - area[1]) * (cover ? 0.42 : 0.5))}px;` : 'left:0;top:0;'}width:${area[0]}px;height:${area[1]}px;padding:${pad}px;${rtl ? 'direction:rtl;' : ''}${panel ? `background:${panel};text-align:center;align-items:center;justify-content:center;box-shadow:0 0 0 ${f1(M * 0.0032)}px ${c.ink} inset,0 ${f1(M * 0.02)}px ${f1(M * 0.06)}px rgba(0,0,0,${night ? 0.5 : 0.22});outline:${f1(M * 0.013)}px solid ${panel};` : ''}}
.title{font-family:${face(t.title)};font-weight:${t.weight};letter-spacing:${rtl ? 0 : t.tight}em;line-height:${rtl || /[^\u0000-\u024f\u1e00-\u1eff\u2000-\u206f]/.test(spec.title) ? 1.2 : t.line};${upper ? 'text-transform:uppercase;' : ''}width:${wideT * 100}%;text-wrap:balance;overflow-wrap:normal;font-optical-sizing:auto}
.over{font-size:calc(${f1(M * 0.0275)}px*var(--k));font-weight:${t.weight > 600 ? 600 : 500};letter-spacing:${rtl ? 0 : 0.02}em;line-height:1.3;color:${layout === 'full' ? c.ink : contrast(c.accent, c.ground) >= 4.5 ? c.accent : c.ink}}
.line{font-size:calc(${f1(M * (layout === 'frame' ? 0.028 : 0.0325))}px*var(--k));line-height:1.36;margin-top:calc(${f1(M * 0.024)}px*var(--k));max-width:${wide ? 34 : 38}em;width:${layout === 'full' && wide ? '56%' : 'auto'};text-wrap:pretty;color:${mix(c.ink, c.ground, 0.08)}}
.back{position:absolute;left:-6%;top:-6%;width:112%;height:112%;object-fit:cover;filter:blur(${f1(M * 0.03)}px) brightness(${night ? 0.6 : 1.05})}
.logo{flex:none;align-self:${layout === 'frame' ? 'center' : 'flex-start'};display:flex;width:fit-content;margin-bottom:calc(${f1(M * 0.026)}px*var(--k));border-radius:${f1(M * 0.008)}px}.logo img{display:block;max-width:${f1(M * 0.3)}px;max-height:${f1(M * 0.1)}px}
.mark{display:block;flex:none;margin-bottom:calc(${f1(M * 0.026)}px*var(--k))}
.top{display:flex}.low{margin-top:auto}.push{flex:1}
${layout === 'full' && !photo ? '' : `.over{margin-bottom:calc(${f1(M * 0.02)}px*var(--k))}`}
.facts{display:grid;${layout === 'full' && wide ? `width:${photo ? 47 : 60}%;` : ''}grid-template-columns:repeat(${layout === 'frame' ? 1 : spec.facts.length === 1 ? 1 : spec.facts.length === 3 && !(wide && layout === 'split') ? 3 : wide && layout === 'full' && spec.facts.length === 4 ? 4 : 2},auto);justify-content:${layout === 'frame' ? 'center' : 'space-between'};gap:calc(${f1(M * 0.018)}px*var(--k)) ${f1(M * 0.04)}px;margin-top:calc(${f1(M * 0.034)}px*var(--k));padding-top:calc(${f1(M * 0.022)}px*var(--k));border-top:${f1(M * 0.0032)}px solid ${layout === 'frame' ? c.accent : c.ink}}
dt{font-size:calc(${f1(M * 0.0205)}px*var(--k));line-height:1.3;color:${contrast(quiet, c.ground) >= 4.6 ? quiet : c.ink}}dd{font-size:calc(${f1(M * (spec.facts.length > 2 ? 0.0305 : 0.036))}px*var(--k));font-weight:${t.weight > 600 ? 700 : 600};line-height:1.22;text-wrap:balance}
.foot{display:flex;flex-wrap:wrap;align-items:center;justify-content:${layout === 'frame' ? 'center' : 'space-between'};gap:calc(${f1(M * 0.018)}px*var(--k)) ${f1(M * 0.03)}px;margin-top:calc(${f1(M * 0.034)}px*var(--k))}
.action{background:${c.accent};color:${on(c.accent, c.ground, on(c.accent, '#ffffff', '#0b0b0b'))};font-size:calc(${f1(M * 0.029)}px*var(--k));font-weight:700;line-height:1.2;padding:${f1(M * 0.015)}px ${f1(M * 0.026)}px;border-radius:${f1(M * 0.006)}px}
.by{font-size:calc(${f1(M * (cover ? 0.034 : 0.0195))}px*var(--k));line-height:1.35;${cover ? `font-weight:600;` : ''}}
.scrim{position:absolute;inset:0;background:linear-gradient(to ${wide ? 'right' : 'bottom'},${photo ? (wide ? `${c.ground} 0%,${c.ground} 29%,${c.ground}d9 40%,${c.ground}66 53%,${c.ground}00 69%` : `${c.ground}00 0%,${c.ground}00 36%,${c.ground}cc 58%,${c.ground}f2 70%,${c.ground} 79%`) : wide ? `${c.ground}e6 0%,${c.ground}d9 34%,${c.ground}66 62%,${c.ground}00 86%` : `${c.ground}8c 0%,${c.ground}00 15%,${c.ground}00 42%,${c.ground}d9 64%,${c.ground}f5 78%,${c.ground} 100%`})}
${layout === 'giant' ? `.words .title{margin:auto 0;color:${c.ink}}` : ''}
</style></head><body><div class="page"><div class="pic">${layout === 'giant' ? '' : picture}</div>${scrim}<div class="words${panel ? ' panel' : ''}">${body}</div>${giant}</div>${layout === 'giant' ? giantScript(picture, c, w, h) : ''}<script>Promise.all([document.fonts.ready,...[...document.images].map((x)=>x.decode())]).then(()=>{${photo && layout !== 'giant' ? `${PLACE}(${JSON.stringify(photo.middle)},${layout === 'full' && !wide ? 0.36 : 0.46},${layout !== 'full' ? 'null' : wide ? `[${Math.round(w * 0.5)},0]` : `[0,${Math.round(h * 0.49)}]`});` : ''}${FIT};${layout === 'giant' ? 'window.fillTitle();' : ''}window.ready=true})</script></body></html>`;
}

const f1 = (n: number) => String(Math.round(n * 10) / 10);

/** The title's letters become a window through which the picture is seen. */
function giantScript(picture: string, c: Colours, w: number, h: number): string {
  const lively = picture.replace('<svg ', `<svg id="fill" `);
  return `<template id="art">${lively}</template><script>window.fillTitle=()=>{const t=document.querySelector('.title'),b=t.getBoundingClientRect(),n=document.getElementById('art').innerHTML,s=getComputedStyle(t);
const R=document.createRange(),L=[];const walk=document.createTreeWalker(t,NodeFilter.SHOW_TEXT);let x;while(x=walk.nextNode()){const parts=x.data.split(/(\\s+)/);let at=0;for(const q of parts){if(q.trim()){R.setStart(x,at);R.setEnd(x,at+q.length);const r=R.getBoundingClientRect();L.push([q,r.left,r.top,r.height])}at+=q.length}}
const up=s.textTransform==='uppercase',cv=document.createElement('canvas').getContext('2d');cv.font=s.fontWeight+' '+s.fontSize+' '+s.fontFamily;const m=cv.measureText('H'),fs=parseFloat(s.fontSize);
const texts=L.map(([q,l,top,hh])=>'<text x="'+l+'" y="'+(top+hh/2+(m.fontBoundingBoxAscent-m.fontBoundingBoxDescent)/2)+'">'+(up?q.toUpperCase():q).replace(/&/g,'&amp;').replace(/</g,'&lt;')+'</text>').join('');
const box=document.querySelector('.behind');box.outerHTML='<svg class="behind" style="position:absolute;left:0;top:0" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}"><defs><clipPath id="ti" style="font:'+s.fontWeight+' '+s.fontSize+' '+s.fontFamily.replace(/"/g,"'")+';letter-spacing:'+s.letterSpacing+'">'+texts+'</clipPath></defs><g clip-path="url(#ti)"><rect width="${w}" height="${h}" fill="${mix(c.accent, c.ground, 0.1)}"/>'+n+'</g></svg>';t.style.color='transparent'}</script>`;
}
