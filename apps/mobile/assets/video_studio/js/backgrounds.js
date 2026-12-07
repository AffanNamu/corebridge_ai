// Procedural animated backgrounds. Every function is a pure function of time, so preview and export match.
import { rnd, clamp } from './util.js';

export function rgba(hex, a = 1) {
  const n = parseInt(hex.slice(1), 16);
  return `rgba(${n >> 16 & 255},${n >> 8 & 255},${n & 255},${a})`;
}
export function mix(h1, h2, t) {
  const a = parseInt(h1.slice(1), 16), b = parseInt(h2.slice(1), 16);
  const c = s => Math.round((a >> s & 255) + ((b >> s & 255) - (a >> s & 255)) * t);
  return '#' + ((1 << 24) | (c(16) << 16) | (c(8) << 8) | c(0)).toString(16).slice(1);
}
const dark = (hex, k = 0.82) => mix(hex, '#05060a', k);
const TAU = Math.PI * 2;

function base(ctx, W, H, top, bottom) {
  const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, top); g.addColorStop(1, bottom);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
}
function glow(ctx, x, y, r, color, a) {
  const g = ctx.createRadialGradient(x, y, 0, x, y, r);
  g.addColorStop(0, rgba(color, a)); g.addColorStop(1, rgba(color, 0));
  ctx.fillStyle = g; ctx.fillRect(x - r, y - r, r * 2, r * 2);
}

export const BACKGROUNDS = {
  solid: { name: 'Solid', draw(ctx, { W, H }, c) { ctx.fillStyle = c[0]; ctx.fillRect(0, 0, W, H); } },

  gradient: {
    name: 'Flow', draw(ctx, { W, H, t }, c) {
      const a = t * 0.25, r = Math.hypot(W, H) / 2, cx = W / 2, cy = H / 2;
      const g = ctx.createLinearGradient(cx - Math.cos(a) * r, cy - Math.sin(a) * r, cx + Math.cos(a) * r, cy + Math.sin(a) * r);
      g.addColorStop(0, dark(c[0], .35)); g.addColorStop(.5 + Math.sin(t * .4) * .2, dark(c[1], .5)); g.addColorStop(1, dark(c[2], .6));
      ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    },
  },

  aurora: {
    name: 'Aurora', draw(ctx, { W, H, t, level }, c) {
      ctx.fillStyle = dark(c[0], .9); ctx.fillRect(0, 0, W, H);
      ctx.globalCompositeOperation = 'lighter';
      const R = Math.max(W, H) * (0.55 + level * 0.08);
      for (let i = 0; i < 5; i++) {
        const x = W * (0.5 + 0.42 * Math.sin(t * (0.11 + i * 0.037) + i * 1.9));
        const y = H * (0.5 + 0.42 * Math.cos(t * (0.09 + i * 0.043) + i * 2.7));
        glow(ctx, x, y, R * (0.7 + 0.3 * rnd(i)), c[i % 3], 0.34);
      }
      ctx.globalCompositeOperation = 'source-over';
    },
  },

  stars: {
    name: 'Starfield', draw(ctx, { W, H, t, S }, c) {
      base(ctx, W, H, dark(c[0], .88), dark(c[1], .93));
      glow(ctx, W / 2, H / 2, Math.max(W, H) * .6, c[0], .22);
      const maxR = Math.hypot(W, H) / 2;
      for (let i = 0; i < 170; i++) {
        const ph = (rnd(i) + t * (0.03 + 0.07 * rnd(i + .3))) % 1, a = rnd(i + .7) * TAU, r = ph * ph * maxR;
        const tw = 0.6 + 0.4 * Math.sin(t * 3 + i);
        ctx.fillStyle = rgba(i % 7 ? '#ffffff' : c[2], clamp(ph * 1.6, 0, 1) * tw);
        ctx.beginPath(); ctx.arc(W / 2 + Math.cos(a) * r, H / 2 + Math.sin(a) * r, (0.6 + ph * 2.6) * S, 0, TAU); ctx.fill();
      }
    },
  },

  bokeh: {
    name: 'Bokeh', draw(ctx, { W, H, t, S, level }, c) {
      base(ctx, W, H, dark(c[0], .72), dark(c[2], .86));
      ctx.globalCompositeOperation = 'lighter';
      for (let i = 0; i < 26; i++) {
        const sp = 0.012 + 0.03 * rnd(i + .2), y = H * (1.15 - ((rnd(i) + t * sp) % 1) * 1.3);
        const x = W * rnd(i + .5) + Math.sin(t * .5 + i) * 40 * S, r = (50 + 150 * rnd(i + .9)) * S * (1 + level * .15);
        const g = ctx.createRadialGradient(x, y, r * .55, x, y, r);
        g.addColorStop(0, rgba(c[i % 3], .16)); g.addColorStop(.85, rgba(c[i % 3], .2)); g.addColorStop(1, rgba(c[i % 3], 0));
        ctx.fillStyle = g; ctx.beginPath(); ctx.arc(x, y, r, 0, TAU); ctx.fill();
      }
      ctx.globalCompositeOperation = 'source-over';
    },
  },

  synth: {
    name: 'Synthwave', draw(ctx, { W, H, t, S, level }, c) {
      const hz = H * 0.58;
      base(ctx, W, H, '#07041a', dark(c[0], .45));
      const sr = Math.min(W, H) * (0.26 + level * 0.015), sy = hz - sr * 0.35;
      const sg = ctx.createLinearGradient(0, sy - sr, 0, sy + sr); sg.addColorStop(0, c[2]); sg.addColorStop(1, c[0]);
      glow(ctx, W / 2, sy, sr * 2.2, c[0], .35);
      ctx.save(); ctx.beginPath(); ctx.rect(0, 0, W, hz); ctx.clip();
      ctx.fillStyle = sg; ctx.beginPath(); ctx.arc(W / 2, sy, sr, 0, TAU); ctx.fill();
      ctx.fillStyle = '#07041a';
      for (let i = 0; i < 6; i++) { const yy = sy + sr * (0.1 + i * 0.16), hh = sr * (0.02 + i * 0.012); ctx.fillRect(W / 2 - sr, yy, sr * 2, hh); }
      ctx.restore();
      ctx.fillStyle = '#060312'; ctx.fillRect(0, hz, W, H - hz);
      ctx.strokeStyle = rgba(c[1], .75); ctx.lineWidth = 2 * S; ctx.beginPath();
      for (let i = 0; i < 14; i++) { const p = ((i + (t * 0.6) % 1) / 14); const y = hz + (H - hz) * p * p; ctx.moveTo(0, y); ctx.lineTo(W, y); }
      for (let i = -12; i <= 12; i++) { ctx.moveTo(W / 2 + i * W * 0.035, hz); ctx.lineTo(W / 2 + i * W * 0.32, H); }
      ctx.stroke();
      glow(ctx, W / 2, hz, W * .8, c[1], .18);
    },
  },

  waves: {
    name: 'Waves', draw(ctx, { W, H, t, level }, c) {
      base(ctx, W, H, dark(c[0], .8), dark(c[1], .7));
      for (let k = 0; k < 5; k++) {
        const y0 = H * (0.48 + k * 0.1), amp = H * (0.035 + level * 0.012) * (1 + k * .2);
        ctx.fillStyle = rgba(c[k % 3], 0.2 + k * 0.05); ctx.beginPath(); ctx.moveTo(0, H);
        for (let x = 0; x <= W + 24; x += 24) {
          ctx.lineTo(x, y0 + Math.sin(x / W * (3 + k) + t * (0.7 + k * 0.23) + k) * amp + Math.sin(x / W * 9 - t * 1.1 + k * 2) * amp * .3);
        }
        ctx.lineTo(W, H); ctx.closePath(); ctx.fill();
      }
    },
  },

  rings: {
    name: 'Pulse', draw(ctx, { W, H, t, S, level }, c) {
      base(ctx, W, H, dark(c[0], .88), '#05060a');
      const cx = W / 2, cy = H / 2, maxR = Math.hypot(W, H) * .55;
      for (let k = 0; k < 8; k++) {
        const ph = (k / 8 + t * 0.09) % 1;
        ctx.strokeStyle = rgba(c[k % 3], (1 - ph) * 0.65); ctx.lineWidth = (3 + level * 14 * (1 - ph)) * S;
        ctx.beginPath(); ctx.arc(cx, cy, ph * maxR, 0, TAU); ctx.stroke();
      }
      glow(ctx, cx, cy, Math.min(W, H) * (0.3 + level * 0.25), c[1], .5);
    },
  },

  bars: {
    name: 'Equalizer', draw(ctx, { W, H, t, level }, c) {
      base(ctx, W, H, dark(c[0], .85), '#05060a');
      const n = 36, bw = W / n, mid = H * 0.5;
      const g = ctx.createLinearGradient(0, mid - H * .3, 0, mid + H * .3);
      g.addColorStop(0, rgba(c[2], .9)); g.addColorStop(.5, rgba(c[1], .95)); g.addColorStop(1, rgba(c[0], .9));
      ctx.fillStyle = g;
      for (let i = 0; i < n; i++) {
        const wob = 0.5 + 0.5 * Math.sin(t * (2.2 + rnd(i) * 5) + i * 1.3), env = Math.sin((i + .5) / n * Math.PI);
        const hh = H * 0.3 * (0.08 + (0.25 + 0.75 * level) * wob * (0.35 + 0.65 * env));
        const x = i * bw + bw * .18, w = bw * .64;
        ctx.beginPath(); ctx.roundRect(x, mid - hh, w, hh * 2, w / 2); ctx.fill();
      }
    },
  },

  vinyl: {
    name: 'Vinyl', draw(ctx, { W, H, t, level }, c) {
      base(ctx, W, H, dark(c[0], .78), '#060608');
      const cx = W / 2, cy = H * 0.5, R = Math.min(W, H) * 0.4;
      glow(ctx, cx, cy, R * 1.9, c[0], .3 + level * .1);
      ctx.save(); ctx.translate(cx, cy); ctx.rotate(t * 1.1);
      ctx.fillStyle = '#0b0b0e'; ctx.beginPath(); ctx.arc(0, 0, R, 0, TAU); ctx.fill();
      ctx.strokeStyle = 'rgba(255,255,255,.055)'; ctx.lineWidth = R * 0.006;
      for (let r = 0.42; r < 0.97; r += 0.035) { ctx.beginPath(); ctx.arc(0, 0, R * r, 0, TAU); ctx.stroke(); }
      for (let k = 0; k < 2; k++) {
        const sh = ctx.createLinearGradient(-R, 0, R, 0);
        sh.addColorStop(0, 'rgba(255,255,255,0)'); sh.addColorStop(.5, 'rgba(255,255,255,.09)'); sh.addColorStop(1, 'rgba(255,255,255,0)');
        ctx.fillStyle = sh; ctx.beginPath(); ctx.moveTo(0, 0); ctx.arc(0, 0, R, k * Math.PI - .22, k * Math.PI + .22); ctx.closePath(); ctx.fill();
      }
      const lg = ctx.createLinearGradient(-R * .36, -R * .36, R * .36, R * .36); lg.addColorStop(0, c[1]); lg.addColorStop(1, c[2]);
      ctx.fillStyle = lg; ctx.beginPath(); ctx.arc(0, 0, R * 0.36, 0, TAU); ctx.fill();
      ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(-R * .2, -R * .012, R * .4, R * .024);
      ctx.fillStyle = '#060608'; ctx.beginPath(); ctx.arc(0, 0, R * 0.035, 0, TAU); ctx.fill();
      ctx.restore();
    },
  },
};

export function drawBackground(ctx, env, bg) {
  const b = BACKGROUNDS[bg?.type] || BACKGROUNDS.aurora;
  const c = bg?.colors?.length >= 3 ? bg.colors : ['#7c5cff', '#22d3ee', '#f472b6'];
  ctx.save(); b.draw(ctx, env, c); ctx.restore();
}

// ---- "Letter" scene: a lined sheet of paper on a wooden table with falling rose petals and drifting dust ----------
/** Paper sheet geometry, shared by the background, the handwritten heading and the ink lyrics. */
export function paperRect(W, H) {
  const w = Math.min(W * 0.78, H * 0.56 * 0.78), h = w / 0.78;
  const cy = Math.max(H * 0.40, h / 2 + H * 0.04);
  return { x: (W - w) / 2, y: cy - h / 2, w, h, cx: W / 2, cy };
}
const sceneCache = new Map();
function letterScene(W, H, c) {
  const key = W + 'x' + H + c.join();
  let cv = sceneCache.get(key); if (cv) return cv;
  cv = document.createElement('canvas'); cv.width = W; cv.height = H;
  const g = cv.getContext('2d'), S = Math.min(W, H) / 1080, wood = c[0], paper = c[1];
  // wooden planks
  g.fillStyle = mix(wood, '#000000', 0.25); g.fillRect(0, 0, W, H);
  const plank = Math.max(60, H / 10);
  for (let y = 0, i = 0; y < H; y += plank, i++) {
    const tone = mix(wood, i % 2 ? '#1a0e08' : '#5a3a26', 0.18 + 0.12 * rnd(i));
    const pg = g.createLinearGradient(0, y, 0, y + plank); pg.addColorStop(0, mix(tone, '#ffffff', 0.04)); pg.addColorStop(1, mix(tone, '#000000', 0.18));
    g.fillStyle = pg; g.fillRect(0, y, W, plank);
    g.strokeStyle = 'rgba(0,0,0,.45)'; g.lineWidth = 3 * S; g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke();
    for (let k = 0; k < 22; k++) {                               // grain streaks
      const yy = y + plank * rnd(i * 31 + k), a = 0.04 + 0.06 * rnd(i * 7 + k);
      g.strokeStyle = rnd(k + i) > 0.5 ? `rgba(0,0,0,${a})` : `rgba(255,220,180,${a * 0.6})`; g.lineWidth = (0.8 + 2 * rnd(k * 3 + i)) * S;
      g.beginPath(); g.moveTo(0, yy);
      for (let x = 0; x <= W; x += W / 12) g.lineTo(x, yy + Math.sin(x / W * 6 + k + i) * plank * 0.05);
      g.stroke();
    }
  }
  const v = g.createRadialGradient(W / 2, H * 0.42, Math.min(W, H) * 0.2, W / 2, H * 0.45, Math.hypot(W, H) * 0.6);
  v.addColorStop(0, 'rgba(255,190,120,.10)'); v.addColorStop(1, 'rgba(0,0,0,.55)'); g.fillStyle = v; g.fillRect(0, 0, W, H);
  // paper
  const P = paperRect(W, H);
  g.save(); g.translate(P.cx, P.cy); g.rotate(-0.006); g.translate(-P.cx, -P.cy);
  g.shadowColor = 'rgba(0,0,0,.55)'; g.shadowBlur = 40 * S; g.shadowOffsetY = 16 * S;
  const pp = g.createLinearGradient(P.x, P.y, P.x + P.w, P.y + P.h);
  pp.addColorStop(0, mix(paper, '#ffffff', 0.25)); pp.addColorStop(0.55, paper); pp.addColorStop(1, mix(paper, '#8a7d62', 0.25));
  g.fillStyle = pp; g.fillRect(P.x, P.y, P.w, P.h); g.shadowColor = 'transparent';
  const ev = g.createRadialGradient(P.cx, P.cy, P.w * 0.2, P.cx, P.cy, P.h * 0.75);
  ev.addColorStop(0, 'rgba(255,255,255,0)'); ev.addColorStop(1, 'rgba(110,90,55,.35)'); g.fillStyle = ev; g.fillRect(P.x, P.y, P.w, P.h);
  g.strokeStyle = 'rgba(120,130,150,.22)'; g.lineWidth = 2 * S; const gap = P.h / 13;
  for (let y = P.y + gap * 2; y < P.y + P.h - gap * 0.5; y += gap) { g.beginPath(); g.moveTo(P.x + P.w * 0.03, y); g.lineTo(P.x + P.w * 0.97, y); g.stroke(); }
  g.strokeStyle = 'rgba(190,80,80,.28)'; g.beginPath(); g.moveTo(P.x + P.w * 0.11, P.y); g.lineTo(P.x + P.w * 0.11, P.y + P.h); g.stroke();
  for (let i = 0; i < 900; i++) { g.fillStyle = `rgba(90,70,40,${0.03 * rnd(i + 0.2)})`; g.fillRect(P.x + P.w * rnd(i), P.y + P.h * rnd(i + 0.5), 2 * S, 2 * S); }
  g.restore();
  if (sceneCache.size > 6) sceneCache.clear();
  sceneCache.set(key, cv); return cv;
}
function petal(ctx, x, y, r, rot, color) {
  ctx.save(); ctx.translate(x, y); ctx.rotate(rot);
  const g = ctx.createRadialGradient(-r * 0.3, -r * 0.2, r * 0.1, 0, 0, r * 1.2);
  g.addColorStop(0, mix(color, '#ff9aa8', 0.35)); g.addColorStop(0.7, color); g.addColorStop(1, mix(color, '#2a0006', 0.5));
  ctx.fillStyle = g; ctx.beginPath();
  ctx.moveTo(0, -r); ctx.bezierCurveTo(r * 0.95, -r * 0.7, r * 0.8, r * 0.75, 0, r * 0.9); ctx.bezierCurveTo(-r * 0.8, r * 0.75, -r * 0.95, -r * 0.7, 0, -r);
  ctx.fill(); ctx.restore();
}
BACKGROUNDS.paper = {
  name: 'Letter', draw(ctx, { W, H, t, S }, c) {
    ctx.drawImage(letterScene(W, H, c), 0, 0);
    for (let i = 0; i < 70; i++) {                               // dust motes in the light
      const sp = 0.004 + 0.01 * rnd(i + 0.1), y = H * (1.05 - ((rnd(i) + t * sp) % 1) * 1.1), x = W * rnd(i + 0.7) + Math.sin(t * 0.3 + i) * 12 * S;
      ctx.fillStyle = `rgba(255,248,230,${(0.25 + 0.5 * rnd(i + 0.3)) * (0.5 + 0.5 * Math.sin(t * 1.7 + i * 2))})`;
      ctx.beginPath(); ctx.arc(x, y, (1 + 2.2 * rnd(i + 0.9)) * S, 0, Math.PI * 2); ctx.fill();
    }
    for (let i = 0; i < 9; i++) {                                // rose petals drifting down
      const dur = 16 + 8 * rnd(i + 0.4), ph = ((t + dur * rnd(i)) % dur) / dur, y = -H * 0.08 + ph * H * 1.16;
      const x = W * (0.04 + 0.92 * rnd(i + 0.8)) + Math.sin(t * 0.6 + i * 1.7) * 40 * S;
      petal(ctx, x, y, (30 + 18 * rnd(i + 0.6)) * S, t * (0.4 + 0.5 * rnd(i)) + i, c[2]);
    }
  },
};

// ---- Nature templates (same looks and slideshow timing as the Android app, mobile/lib/nature.dart) ---------------
export const NATURE = {
  madinah: { name: 'Madinah', sky: ['#0b1e4a', '#2a4b8c', '#6b4a2a'], particle: 'glow' },
  leaves: { name: 'Green Leaves', sky: ['#0f3d22', '#2e7d32', '#0a2614'], particle: 'leaf' },
  blossom: { name: 'Cherry Blossom', sky: ['#fce4ec', '#f2a7c3', '#8e5a7e'], particle: 'blossom' },
  fireflies: { name: 'Forest Fireflies', sky: ['#07170f', '#14402a', '#020805'], particle: 'firefly' },
  fields: { name: 'Golden Fields', sky: ['#ffd08a', '#e08a3c', '#5b3a1a'], particle: 'seed' },
  rain: { name: 'Gentle Rain', sky: ['#22313f', '#3a5269', '#0e161f'], particle: 'rain' },
};
const LEAF_COLORS = ['#66bb6a', '#9ccc65', '#2e7d32', '#c5e1a5', '#43a047'], BLOSSOM_COLORS = ['#f8bbd0', '#f48fb1', '#fce4ec'];
// 7 s per slide normally; shorter (down to 2.5 s) with many photos so every photo is shown; at most 60 slides.
// Same rule as the app (mobile/lib/nature.dart slideSegMs).
export const MAX_PHOTOS = 50;
export const slideSegMs = (durMs, photos = 1) => Math.max(Math.ceil(durMs / 60), photos > 1 ? Math.min(7000, Math.max(2500, Math.floor(durMs / photos))) : 7000);
export const SLIDE_FADE_MS = 1000;

function natureSky(ctx, W, H, n) {
  const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, n.sky[0]); g.addColorStop(0.55, n.sky[1]); g.addColorStop(1, n.sky[2]);
  ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
  glow(ctx, W * 0.7, H * 0.18, H * 0.6, n.particle === 'seed' ? '#fff1c1' : n.particle === 'firefly' ? '#96ffb0' : '#ffffff', n.particle === 'seed' ? 0.6 : 0.18);
  const v = ctx.createRadialGradient(W / 2, H / 2, Math.max(W, H) * 0.34, W / 2, H / 2, Math.max(W, H) * 0.75);
  v.addColorStop(0, 'rgba(0,0,0,0)'); v.addColorStop(1, 'rgba(0,0,0,.45)'); ctx.fillStyle = v; ctx.fillRect(0, 0, W, H);
}
function leafShape(ctx, r) {
  ctx.beginPath(); ctx.moveTo(0, -r); ctx.bezierCurveTo(r * 0.62, -r * 0.6, r * 0.62, r * 0.6, 0, r * 1.05); ctx.bezierCurveTo(-r * 0.62, r * 0.6, -r * 0.62, -r * 0.6, 0, -r);
}
/** Animated particles of a nature theme (over a sky or a photo slideshow). */
export function drawNatureParticles(ctx, { W, H, t, S }, type) {
  const n = NATURE[type]; if (!n) return;
  ctx.save();
  if (n.particle === 'leaf' || n.particle === 'blossom') {
    const leaf = n.particle === 'leaf', count = leaf ? 12 : 18;
    for (let i = 0; i < count; i++) {
      const dur = (leaf ? 10 : 12) + 6 * rnd(i + 0.4), ph = ((t + dur * rnd(i)) % dur) / dur;
      const y = -H * 0.08 + ph * H * 1.16, x = W * rnd(i + 0.8) + Math.sin(t * 0.8 + i * 1.3) * 60 * S;
      const r = (leaf ? 26 + 16 * rnd(i + 0.6) : 14 + 9 * rnd(i + 0.6)) * S;
      ctx.save(); ctx.translate(x, y); ctx.rotate(t * (0.6 + 0.6 * rnd(i)) + i); ctx.scale(1, 0.55 + 0.45 * Math.cos(t * 1.4 + i));
      const col = leaf ? LEAF_COLORS[i % LEAF_COLORS.length] : BLOSSOM_COLORS[i % BLOSSOM_COLORS.length];
      ctx.globalAlpha = 0.92; ctx.fillStyle = col; leafShape(ctx, r); ctx.fill();
      if (leaf) { ctx.strokeStyle = mix(col, '#1b5e20', 0.5); ctx.lineWidth = 1.6 * S; ctx.beginPath(); ctx.moveTo(0, -r * 0.8); ctx.lineTo(0, r * 0.9); ctx.stroke(); }
      ctx.restore();
    }
  } else if (n.particle === 'firefly') {
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 16; i++) {
      const x = W * (0.08 + 0.84 * rnd(i)) + Math.sin(t * 0.35 + i * 2.1) * 70 * S, y = H * (0.15 + 0.75 * rnd(i + 0.5)) + Math.cos(t * 0.28 + i) * 90 * S;
      const a = clamp(0.5 + 0.5 * Math.sin(t * (1.2 + rnd(i)) + i * 3), 0, 1);
      glow(ctx, x, y, 26 * S, '#dcff8c', 0.35 * a);
      ctx.fillStyle = `rgba(240,255,190,${a})`; ctx.beginPath(); ctx.arc(x, y, 4.5 * S, 0, Math.PI * 2); ctx.fill();
    }
  } else if (n.particle === 'seed') {
    for (let i = 0; i < 22; i++) {
      const dur = 14 + 8 * rnd(i + 0.4), ph = ((t + dur * rnd(i)) % dur) / dur;
      const x = W * (rnd(i + 0.8) - 0.1) + ph * W * 0.35, y = H * (1.05 - ph * 1.1) + Math.sin(t + i) * 30 * S;
      glow(ctx, x, y, (6 + 5 * rnd(i)) * S, '#ffffff', 0.9);
    }
  } else if (n.particle === 'glow') {
    ctx.globalCompositeOperation = 'lighter';
    for (let i = 0; i < 26; i++) {
      const dur = 12 + 8 * rnd(i + 0.4), ph = ((t + dur * rnd(i)) % dur) / dur;
      const x = W * rnd(i + 0.8) + Math.sin(t * 0.5 + i) * 30 * S, y = H * (1.05 - ph * 1.1);
      const a = clamp(Math.sin(ph * Math.PI) * (0.55 + 0.45 * Math.sin(t * 2 + i)), 0, 1);
      glow(ctx, x, y, (14 + 10 * rnd(i)) * S, '#ffd682', 0.4 * a);
      ctx.fillStyle = `rgba(255,240,200,${a})`; ctx.beginPath(); ctx.arc(x, y, (2 + 2 * rnd(i + 0.2)) * S, 0, Math.PI * 2); ctx.fill();
    }
  } else if (n.particle === 'rain') {
    ctx.strokeStyle = 'rgba(227,242,253,.4)'; ctx.lineWidth = 2 * S; ctx.beginPath();
    for (let i = 0; i < 80; i++) {
      const sp = 0.9 + 0.5 * rnd(i), ph = ((t / sp + rnd(i)) % 1), x = W * rnd(i + 0.3) - ph * 60 * S, y = -H * 0.05 + ph * H * 1.1;
      ctx.moveTo(x, y); ctx.lineTo(x - 8 * S, y + 60 * S);
    }
    ctx.stroke();
  }
  ctx.restore();
}
for (const [id, n] of Object.entries(NATURE)) {
  BACKGROUNDS[id] = { name: n.name, nature: true, draw(ctx, env) { natureSky(ctx, env.W, env.H, n); drawNatureParticles(ctx, env, id); } };
}

/** Photo slideshow: slide k shows photo k % n from k*seg with a 1 s crossfade and a slow, alternating pan. */
export function drawSlideshow(ctx, { W, H, t, dur }, imgs) {
  const seg = slideSegMs(Math.max(1, dur * 1000), imgs.length), tm = t * 1000, k = Math.floor(tm / seg), local = tm - k * seg;
  const draw = (idx, progress, alpha) => {
    const im = imgs[((idx % imgs.length) + imgs.length) % imgs.length]; if (!im?.img) return;
    const s = Math.max(W / im.w, H / im.h) * 1.1, dx = ((idx % 2 === 0 ? progress : 1 - progress) * 0.1 - 0.05) * W;
    ctx.globalAlpha = alpha; ctx.drawImage(im.img, W / 2 - im.w * s / 2 + dx, H / 2 - im.h * s / 2, im.w * s, im.h * s);
  };
  ctx.save(); ctx.fillStyle = '#000'; ctx.fillRect(0, 0, W, H);
  const fade = k > 0 && local < SLIDE_FADE_MS ? local / SLIDE_FADE_MS : 1;
  if (fade < 1) draw(k - 1, clamp((local + seg) / (seg + SLIDE_FADE_MS), 0, 1), 1);
  draw(k, clamp(local / (seg + SLIDE_FADE_MS), 0, 1), fade);
  ctx.restore();
}
