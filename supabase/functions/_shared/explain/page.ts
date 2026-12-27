// The page that plays a film: for the website (a frame without rights), the app, and the video renderer.
import type { Film } from './scene.ts';
import { PLAYER } from './player_text.ts';

const safe = (x: unknown) => JSON.stringify(x).replace(/</g, '\\u003c').replace(/\u2028/g, '\\u2028').replace(/\u2029/g, '\\u2029');
const text = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;');
const RULES = "default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; font-src data:";

const STYLE = `*{box-sizing:border-box}html,body{margin:0;height:100%}
body{font-family:'Inter Tight',system-ui,-apple-system,'Segoe UI',Roboto,'Noto Sans',sans-serif;display:flex;flex-direction:column;background:var(--bg);color:var(--ink);-webkit-text-size-adjust:100%;overflow:hidden}
body.dark{--bg:#0B110D;--ink:#F0F6F1;--soft:#A9BBAD;--edge:#2E4034;--on:#4FCB79;--ok:#5ED584;--design:#5AA9EE}
body.light{--bg:#F5F8F5;--ink:#0F1F14;--soft:#4B5F50;--edge:#CBD8CD;--on:#15803D;--ok:#0B7A35;--design:#1F6FB5}
#stage{flex:1;min-height:0;width:100%;display:block;touch-action:pan-y;cursor:grab}
#words{padding:4px 16px 14px;max-width:920px;width:100%;margin:0 auto}
#bar{display:flex;gap:4px;margin:0 0 6px}#bar button{flex:1 1 0;height:28px;padding:0;border:0;background:none;cursor:pointer}
#bar i{display:block;height:4px;border-radius:2px;background:var(--edge);overflow:hidden}#bar u{display:block;height:100%;width:0;background:var(--on)}
#row{display:flex;align-items:center;gap:10px;min-height:44px}
#play{flex:none;width:44px;height:44px;border-radius:50%;border:1px solid var(--edge);background:none;color:var(--ink);cursor:pointer;display:grid;place-items:center;padding:0}
#play::before{content:'';width:0;height:0;margin-left:3px;border-left:14px solid currentColor;border-top:9px solid transparent;border-bottom:9px solid transparent}
#play.on::before{width:12px;height:15px;margin:0;border:solid currentColor;border-width:0 4px}
#title{margin:0;font-size:17px;line-height:1.25;font-weight:650;flex:1;min-width:0;text-wrap:balance}#step{color:var(--soft);font-size:13px;font-variant-numeric:tabular-nums;white-space:nowrap}
#say{margin:6px 0 0;font-size:15px;line-height:1.45;color:var(--ink);min-height:2.9em;text-wrap:pretty}
#basis{display:inline-block;margin:8px 0 0;font-size:12.5px;font-weight:600;color:var(--soft);border:1px dashed var(--soft);border-radius:99px;padding:3px 10px}
#basis.design{color:var(--design);border:1px solid var(--design)}#basis.verified{color:var(--ok);border:1px solid var(--ok)}
button:focus-visible{outline:2px solid var(--on);outline-offset:2px}
@media (max-height:420px){#say{min-height:0;font-size:14px}#basis{margin-top:4px}}`;

/** The colours of a film with a look of its own, for the words around the drawing. */
const own = (f: Film) => (f.paint ? `body.${f.theme}{--bg:${f.paint.bg};--ink:${f.paint.ink};--soft:${f.paint.soft};--edge:${f.paint.edge};--on:${f.paint.on};--ok:${f.paint.good};--design:${f.paint.ink}}` : '') +
  (f.style?.big ? '#title{font-size:21px}#say{font-size:19px}' : '');

/** A page of its own, without any request to the network. */
export function filmPage(film: Film, autoplay = true): string {
  const { mode: _m, ...rest } = film, screen = { ...rest, autoplay };
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta http-equiv="Content-Security-Policy" content="${RULES}"><title>${text(film.title)}</title><style>${STYLE}${own(film)}</style></head>` +
    `<body class="${film.theme}"><canvas id="stage" role="img" aria-label="${text(film.title).replace(/"/g, '&quot;')}"></canvas><div id="words"><div id="bar"></div><div id="row"><button id="play" type="button"></button><h1 id="title"></h1><span id="step"></span></div><p id="say" aria-live="polite"></p><span id="basis"></span></div>` +
    `<script type="application/json" id="aro-film">${safe(screen)}</script><script>${PLAYER}</script></body></html>`;
}

/** The same film as a composition for the video renderer: a whole film, or one scene of it. */
export function filmVideo(film: Film, size: { width: number; height: number }, scene?: number): string {
  const total = film.scenes.reduce((n, s) => n + s.seconds, 0), from = scene === undefined ? 0 : film.scenes.slice(0, scene).reduce((n, s) => n + s.seconds, 0), length = scene === undefined ? total : film.scenes[scene].seconds;
  const { tape: _, ...clean } = film, all = { ...clean, ...size, mode: 'video', from, length };
  return `<!DOCTYPE html><html lang="en"><head><meta charset="utf-8"><title>${text(film.title)}</title><style>html,body{margin:0;background:${film.paint?.bg ?? (film.theme === 'light' ? '#F5F8F5' : '#0B110D')}}#root{position:relative;width:${size.width}px;height:${size.height}px;overflow:hidden}canvas{display:block;width:${size.width}px;height:${size.height}px}</style></head>` +
    `<body><div id="root" data-composition-id="root" data-start="0" data-duration="${length.toFixed(3)}" data-width="${size.width}" data-height="${size.height}"><canvas id="stage"></canvas></div>` +
    `<script type="application/json" id="aro-film">${safe(all)}</script><script>${PLAYER}</script></body></html>`;
}
