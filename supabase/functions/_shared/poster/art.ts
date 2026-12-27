// The pictures behind ARO's posters, flyers and covers (docs/POSTERS.md): each one is drawn by code as SVG, from a seed, in the
// poster's own colours. No photo, no logo and no artist's work is used, and the same poster always comes out the same.
//
// After the working method of `canvas-design` in anthropics/skills (Apache-2.0): one idea, repeated marks with a system behind
// them, few colours. The code and every drawing here are ARO's own.

export interface Colours {
  /** The page. */
  ground: string;
  /** Words on the page. */
  ink: string;
  accent: string;
  second: string;
  third: string;
}

export type Rng = () => number;

/** The same seed always gives the same numbers (mulberry32). */
export function rng(seed: string): Rng {
  let h = 1779033703 ^ seed.length;
  for (let i = 0; i < seed.length; i++) h = Math.imul(h ^ seed.charCodeAt(i), 3432918353), h = (h << 13) | (h >>> 19);
  return () => {
    h = (h + 0x6d2b79f5) | 0;
    let t = Math.imul(h ^ (h >>> 15), 1 | h);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const hex = (c: string) => [1, 3, 5].map((i) => parseInt(c.slice(i, i + 2), 16));
export const mix = (a: string, b: string, t: number) => {
  const [x, y] = [hex(a), hex(b)];
  return `#${x.map((v, i) => Math.round(v + (y[i] - v) * t).toString(16).padStart(2, '0')).join('')}`;
};
const lum = (c: string) => {
  const [r, g, b] = hex(c).map((v) => ((v /= 255) <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
export const contrast = (a: string, b: string) => {
  const [x, y] = [lum(a), lum(b)];
  return (Math.max(x, y) + 0.05) / (Math.min(x, y) + 0.05);
};
export const dark = (c: string) => lum(c) < 0.18;
const f = (n: number) => String(Math.round(n * 10) / 10);
const P = (x: number, y: number) => `${f(x)} ${f(y)}`;

type Draw = (w: number, h: number, c: Colours, r: Rng) => string;

/** A ball lit from one side: the shading that makes flat shapes look like things. */
const ball = (id: string, light: string, mid: string, deep: string, x = 0.34, y = 0.28) =>
  `<radialGradient id="${id}" cx="${x}" cy="${y}" r="0.86"><stop offset="0" stop-color="${light}"/><stop offset="0.42" stop-color="${mid}"/><stop offset="1" stop-color="${deep}"/></radialGradient>`;

const orbit: Draw = (w, h, c, r) => {
  const R = Math.min(w, h) * 0.31, x = w * (0.5 + (r() - 0.5) * 0.16), y = h * 0.44, tilt = -24 + r() * 14;
  let rings = '', front = '', bodies = '';
  for (let i = 0; i < 26; i++) {
    const rx = R * (1.3 + i * 0.052), ry = rx * 0.27, o = 0.95 - i * 0.03, s = i % 7 === 3 ? 5 : i % 3 === 0 ? 2.2 : 1;
    const col = i % 7 === 3 ? c.accent : mix(c.ink, c.third, i / 26);
    rings += `<ellipse rx="${f(rx)}" ry="${f(ry)}" stroke="${col}" stroke-width="${s}" opacity="${f(o)}"/>`;
    front += `<path d="M${P(-rx, 0)}A${f(rx)} ${f(ry)} 0 0 0 ${P(rx, 0)}" stroke="${col}" stroke-width="${s}" opacity="${f(o)}"/>`;
  }
  for (let i = 0; i < 5; i++) {
    const a = r() * Math.PI * 2, q = R * (1.75 + r() * 0.8), s = R * (0.03 + r() * 0.07);
    bodies += `<circle cx="${f(Math.cos(a) * q)}" cy="${f(Math.sin(a) * q * 0.27)}" r="${f(s)}" fill="url(#${i % 2 ? 'obB' : 'obA'})"/>`;
  }
  let stars = '';
  for (let i = 0; i < 260; i++) stars += `<circle cx="${f(r() * w)}" cy="${f(r() * h)}" r="${f(0.6 + r() ** 5 * 3)}" opacity="${f(0.2 + r() * 0.7)}"/>`;
  return `<defs>${ball('obA', mix(c.third, '#ffffff', 0.5), c.accent, mix(c.accent, c.ground, 0.86))}${ball('obB', mix(c.second, '#ffffff', 0.6), c.second, mix(c.second, c.ground, 0.8))}
<radialGradient id="obG"><stop offset="0.3" stop-color="${c.second}" stop-opacity="0.55"/><stop offset="1" stop-color="${c.second}" stop-opacity="0"/></radialGradient></defs>
<g fill="${c.ink}">${stars}</g><circle cx="${f(x)}" cy="${f(y)}" r="${f(R * 2.6)}" fill="url(#obG)"/>
<g transform="translate(${P(x, y)}) rotate(${f(tilt)})" fill="none">${rings}<circle r="${f(R)}" fill="url(#obA)"/>${front}${bodies}</g>`;
};

/** Hundreds of thin lines that follow one another: a ribbon in space. */
const ribbon: Draw = (w, h, c, r) => {
  const bands = 3, lines = 120;
  let out = '';
  for (let b = 0; b < bands; b++) {
    const [from, to] = [[c.second, c.accent], [c.accent, c.third], [c.third, c.second]][b];
    const base = h * (0.24 + b * 0.24), p = Array.from({ length: 8 }, () => r() * Math.PI * 2), amp = h * (0.13 + r() * 0.1);
    for (let i = 0; i < lines; i++) {
      const t = i / (lines - 1), pts: [number, number][] = [];
      for (let k = 0; k <= 9; k++) {
        const u = k / 9, x = -w * 0.1 + u * w * 1.2;
        const twist = Math.sin(u * 4.4 + p[2] + b) * h * 0.17;
        pts.push([x, base + Math.sin(u * 4.1 + p[0]) * amp + Math.sin(u * 7.3 + p[1]) * amp * 0.3 + (t - 0.5) * twist + Math.sin(u * 3 + t * 2.4 + p[3]) * h * 0.035]);
      }
      let d = `M${P(...pts[0])}`;
      for (let k = 0; k < 9; k++) {
        const a = pts[Math.max(0, k - 1)], q = pts[k], s = pts[k + 1], e = pts[Math.min(9, k + 2)];
        d += `C${P(q[0] + (s[0] - a[0]) / 6, q[1] + (s[1] - a[1]) / 6)} ${P(s[0] - (e[0] - q[0]) / 6, s[1] - (e[1] - q[1]) / 6)} ${P(...s)}`;
      }
      out += `<path d="${d}" stroke="${mix(from, to, t)}" stroke-width="${f(1.1 + 1.6 * Math.sin(t * Math.PI))}" opacity="${f(0.35 + 0.6 * Math.sin(t * Math.PI))}"/>`;
    }
  }
  return `<g fill="none">${out}</g>`;
};

/** A low sun over land that lies in layers. */
const horizon: Draw = (w, h, c, r) => {
  const R = Math.min(w, h) * 0.3, x = w * (0.36 + r() * 0.28), y = h * 0.4;
  let cuts = '', land = '';
  for (let i = 0; i < 9; i++) cuts += `<rect x="${f(x - R)}" y="${f(y + R * (0.08 + i * 0.105))}" width="${f(R * 2)}" height="${f(3 + i * R * 0.007)}" fill="#000"/>`;
  for (let i = 0; i < 7; i++) {
    const t = i / 6, top = h * (0.5 + i * 0.075), a = h * (0.075 - i * 0.006), p = [r() * 7, r() * 7, r() * 7];
    let d = `M0 ${f(h)}L0 ${f(top)}`;
    for (let k = 0; k <= 80; k++) { const u = k / 80; d += `L${P(u * w, top + Math.sin(u * 5 + p[0]) * a * 0.6 + Math.sin(u * 11 + p[1]) * a * 0.3 + Math.sin(u * 23 + p[2]) * a * 0.12)}`; }
    land += `<path d="${d}L${P(w, h)}Z" fill="url(#hz${i})"/>`;
    
  }
  const grads = Array.from({ length: 7 }, (_, i) => { const t = i / 6, top = mix(mix(c.accent, c.second, Math.min(1, t * 1.7)), c.ground, dark(c.ground) ? t * 0.86 : t * 0.2); return `<linearGradient id="hz${i}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${top}"/><stop offset="0.7" stop-color="${mix(top, c.ground, 0.72)}"/></linearGradient>`; }).join('');
  return `<defs>${grads}<linearGradient id="hzS" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.third}"/><stop offset="1" stop-color="${c.accent}"/></linearGradient>
<linearGradient id="hzK" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.ground}"/><stop offset="0.62" stop-color="${mix(c.ground, c.second, 0.55)}"/><stop offset="1" stop-color="${mix(c.second, c.accent, 0.5)}"/></linearGradient>
<radialGradient id="hzG"><stop offset="0.25" stop-color="${c.third}" stop-opacity="0.5"/><stop offset="1" stop-color="${c.third}" stop-opacity="0"/></radialGradient><mask id="hzM"><rect width="${w}" height="${h}" fill="#fff"/>${cuts}</mask></defs>
<rect width="${w}" height="${h}" fill="url(#hzK)"/><circle cx="${f(x)}" cy="${f(y)}" r="${f(R * 2.3)}" fill="url(#hzG)"/><circle cx="${f(x)}" cy="${f(y)}" r="${f(R)}" fill="url(#hzS)" mask="url(#hzM)"/>${land}`;
};

/** A strict grid of circles, quarters and squares. */
const blocks: Draw = (w, h, c, r) => {
  const n = w >= h ? 8 : 5, s = w / n, rows = Math.ceil(h / s), cols = [c.accent, c.second, c.third, c.ink, mix(c.ground, c.ink, 0.12)];
  let out = '', last = -1;
  for (let y = 0; y < rows; y++) for (let x = 0; x < n; x++) {
    let a = Math.floor(r() * cols.length); if (a === last) a = (a + 1) % cols.length; last = a;
    const b = (a + 1 + Math.floor(r() * (cols.length - 1))) % cols.length, k = Math.floor(r() * 8), t = Math.floor(r() * 4) * 90, H = s / 2;
    const shape = [
      `<path d="M${-H} ${-H}A${s} ${s} 0 0 1 ${H} ${H}L${-H} ${H}Z" fill="${cols[b]}"/>`,
      `<circle r="${H}" fill="${cols[b]}"/><circle r="${H * 0.42}" fill="${cols[a]}"/>`,
      `<path d="M${-H} ${-H}A${H} ${H} 0 0 1 ${H} ${-H}ZM${-H} 0A${H} ${H} 0 0 1 ${H} 0Z" transform="translate(0 ${H})" fill="${cols[b]}"/>`,
      Array.from({ length: 6 }, (_, i) => `<rect x="${f(-H + i * s / 6)}" y="${-H}" width="${f(s / 12)}" height="${s}" fill="${cols[b]}"/>`).join(''),
      `<path d="M${-H} ${H}L${H} ${H}L${H} ${-H}Z" fill="${cols[b]}"/>`,
      `<path d="M${-H} ${-H}A${H} ${H} 0 0 1 ${-H} ${H}ZM${H} ${-H}A${H} ${H} 0 0 0 ${H} ${H}Z" fill="${cols[b]}"/>`,
      Array.from({ length: 4 }, (_, i) => `<path d="M${-H} ${-H}m${s * (0.25 + i * 0.25)} 0A${s * (0.25 + i * 0.25)} ${s * (0.25 + i * 0.25)} 0 0 1 ${-H} ${f(-H + s * (0.25 + i * 0.25))}" fill="none" stroke="${cols[b]}" stroke-width="${f(s * 0.1)}"/>`).join(''),
      '',
    ][k];
    out += `<g transform="translate(${P(x * s + H, y * s + H)}) rotate(${t})"><svg x="${-H}" y="${-H}" width="${s}" height="${s}" viewBox="${-H} ${-H} ${s} ${s}"><rect x="${-H}" y="${-H}" width="${s}" height="${s}" fill="${cols[a]}"/>${shape}</svg></g>`;
  }
  return out;
};

/** A cut jewel from above: the facets of a brilliant, each with its own light. */
const crystal: Draw = (w, h, c, r) => {
  const cx = w * 0.5, cy = h * 0.42, R = Math.min(w, h * 0.8) * 0.4, at = (q: number, deg: number): [number, number] => [cx + Math.cos((deg - 90) * Math.PI / 180) * q * R, cy + Math.sin((deg - 90) * Math.PI / 180) * q * R];
  const shade = (t: number) => (t > 0.72 ? mix(c.third, '#ffffff', (t - 0.72) * 3) : t > 0.42 ? mix(c.accent, c.third, (t - 0.42) / 0.3) : mix(mix(c.second, c.ground, 0.7), c.accent, t / 0.42));
  let out = '';
  const face = (pts: [number, number][], t: number) => { const v = Math.max(0, Math.min(1, t)); out += `<path d="M${pts.map((p) => P(...p)).join('L')}Z" fill="${shade(v)}" stroke="${mix(shade(v), '#ffffff', 0.35)}" stroke-width="1.6" stroke-linejoin="round"/>`; };
  const light = (deg: number) => 0.44 + 0.34 * Math.cos((deg + 42) * Math.PI / 180), odd = () => (r() - 0.5) * 0.42;
  for (let k = 0; k < 8; k++) {
    const a = k * 45, T = at(0.52, a), T2 = at(0.52, a + 45), S = at(0.7, a + 22.5), S0 = at(0.7, a - 22.5), G = at(1, a), G2 = at(1, a + 45), M = at(1, a + 22.5), K = at(0.76, a);
    face([T, S0, K], light(a) + odd()); face([T, K, S], light(a) + odd()); face([S0, G, K], light(a) + odd()); face([K, G, S], light(a) + odd());
    face([S, G, at(1.0, a + 11.25), M], light(a + 12) - 0.12 + odd()); face([S, M, at(1.0, a + 33.75), G2], light(a + 34) - 0.12 + odd());
    face([T, S, T2], light(a + 202) + 0.12 + odd());
  }
  // What is seen through the flat top: the lower facets, as bright and dark arrows.
  for (let k = 0; k < 16; k++) {
    const a = k * 22.5, q = k % 2 ? 0.482 : 0.52, n = k % 2 ? 0.52 : 0.482, I = at(0.25, a + 11.25), A = at(q, a), B = at(n, a + 22.5), C = at(0, 0), I0 = at(0.25, a - 11.25);
    face([A, I, B], (k % 2 ? 0.2 : 0.78) + odd() * 0.7); face([A, I0, I], (k % 2 ? 0.66 : 0.16) + odd() * 0.6); face([C, I0, I], (k % 2 ? 0.12 : 0.6) + odd());
  }
  let rays = '', stars = '';
  for (let i = 0; i < 144; i++) { const a = i * 2.5 * Math.PI / 180, long = i % 6 === 0, q = R * 1.16, e = q + R * (long ? 0.55 + r() * 0.5 : 0.05 + r() * 0.16); rays += `<path d="M${P(cx + Math.cos(a) * q, cy + Math.sin(a) * q)}L${P(cx + Math.cos(a) * e, cy + Math.sin(a) * e)}" opacity="${long ? 0.85 : 0.5}"/>`; }
  for (const [deg, q, z] of [[-38, 0.86, 0.3], [64, 0.62, 0.16], [205, 0.92, 0.12]]) { const [x, y] = at(q, deg), L = R * z; stars += `<path d="M${P(x, y - L)}Q${P(x, y)} ${P(x + L, y)}Q${P(x, y)} ${P(x, y + L)}Q${P(x, y)} ${P(x - L, y)}Q${P(x, y)} ${P(x, y - L)}Z"/>`; }
  return `<defs><radialGradient id="crG"><stop offset="0.3" stop-color="${c.second}" stop-opacity="0.75"/><stop offset="1" stop-color="${c.second}" stop-opacity="0"/></radialGradient></defs><circle cx="${f(cx)}" cy="${f(cy)}" r="${f(R * 2.2)}" fill="url(#crG)"/><g stroke="${c.ink}" stroke-width="2">${rays}</g>${out}<g fill="#ffffff">${stars}</g>`;
};

/** Copper on a board: a chip in the middle, tracks that only turn by 45 degrees. */
const circuit: Draw = (w, h, c, r) => {
  const cx = w / 2, cy = h * 0.42, S = Math.min(w, h) * 0.17, pins = 13, step = (S * 2 * 0.86) / (pins - 1);
  let tracks = '', pads = '', glow = '';
  for (let side = 0; side < 4; side++) for (let i = 0; i < pins; i++) {
    const o = (i - (pins - 1) / 2) * step, away = Math.abs(i - (pins - 1) / 2), dir = Math.sign(o) || (r() < 0.5 ? 1 : -1);
    const l1 = S * (1.16 + (pins / 2 - away) * 0.085), fan = away * step * (0.7 + r() * 0.4) + step * 1.2, l3 = Math.max(w, h) * (0.06 + r() * 0.55);
    const loc: [number, number][] = [[S * 1.02, o], [l1, o], [l1 + fan, o + dir * fan], [l1 + fan + l3, o + dir * fan]];
    const turn = ([a, b]: [number, number]): [number, number] => (side === 0 ? [cx + a, cy + b] : side === 1 ? [cx - a, cy - b] : side === 2 ? [cx - b, cy + a] : [cx + b, cy - a]);
    const pts = loc.map(turn), hot = r() < 0.2, col = hot ? c.accent : mix(c.second, c.third, r() * 0.6), d = `M${pts.map((p) => P(...p)).join('L')}`;
    tracks += `<path d="${d}" stroke="${col}" stroke-width="${hot ? 5 : 3.4}" opacity="${hot ? 1 : f(0.45 + r() * 0.45)}"/>`;
    if (hot) glow += `<path d="${d}" stroke="${c.accent}" stroke-width="20" opacity="0.22"/>`;
    const e = pts[3]; pads += `<circle cx="${f(e[0])}" cy="${f(e[1])}" r="${hot ? 12 : 8}" fill="${c.ground}" stroke="${col}" stroke-width="${hot ? 6 : 4}"/>`;
    const [q0, q1] = [turn([S * 0.98, o - step * 0.24]), turn([S * 1.13, o + step * 0.24])];
    pads += `<rect x="${f(Math.min(q0[0], q1[0]))}" y="${f(Math.min(q0[1], q1[1]))}" width="${f(Math.abs(q1[0] - q0[0]))}" height="${f(Math.abs(q1[1] - q0[1]))}" rx="2" fill="${mix(c.third, '#ffffff', 0.3)}"/>`;
  }
  const n = 9, q = (S * 1.24) / n; let die = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) { const t = Math.hypot(x - 4, y - 4) / 5.6; die += `<rect x="${f(cx - S * 0.62 + x * q + q * 0.1)}" y="${f(cy - S * 0.62 + y * q + q * 0.1)}" width="${f(q * 0.8)}" height="${f(q * 0.8)}" rx="${f(q * 0.1)}" fill="${mix(mix(c.accent, c.third, r() * 0.7), c.ground, Math.min(0.92, t + r() * 0.35))}"/>`; }
  let dots = ''; const g = Math.min(w, h) / 34;
  for (let y = g / 2; y < h; y += g) for (let x = g / 2; x < w; x += g) dots += `<circle cx="${f(x)}" cy="${f(y)}" r="1.3"/>`;
  return `<defs><linearGradient id="ciB" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${mix(c.ground, '#ffffff', 0.2)}"/><stop offset="1" stop-color="${mix(c.ground, '#000000', 0.5)}"/></linearGradient><radialGradient id="ciG"><stop offset="0" stop-color="${c.accent}" stop-opacity="0.42"/><stop offset="1" stop-color="${c.accent}" stop-opacity="0"/></radialGradient></defs>
<g fill="${c.ink}" opacity="0.2">${dots}</g><circle cx="${f(cx)}" cy="${f(cy)}" r="${f(S * 3.4)}" fill="url(#ciG)"/><g fill="none" stroke-linejoin="round">${glow}${tracks}</g>${pads}
<rect x="${f(cx - S)}" y="${f(cy - S)}" width="${f(S * 2)}" height="${f(S * 2)}" rx="${f(S * 0.07)}" fill="url(#ciB)" stroke="${mix(c.ground, c.ink, 0.4)}" stroke-width="2"/>${die}<circle cx="${f(cx - S * 0.82)}" cy="${f(cy + S * 0.82)}" r="${f(S * 0.05)}" fill="${c.accent}"/>`;
};

/** Fronds, back to front. */
const leaves: Draw = (w, h, c, r) => {
  const M = Math.min(w, h); let out = '', defs = '';
  const frond = (x: number, y: number, a: number, len: number, col: string, n: number, bend: number) => {
    let s = '', px = x, py = y; const spine: [number, number][] = [[x, y]];
    for (let i = 1; i <= n; i++) {
      const t = i / n, b = a + bend * t, l = len / n; px += Math.cos(b) * l; py += Math.sin(b) * l; spine.push([px, py]);
      const L = len * 0.36 * Math.sin(Math.min(1, t * 0.86 + 0.14) * Math.PI) ** 0.8 + len * 0.02, W = L * 0.13;
      for (const q of [-1, 1]) {
        const e = b + q * (1.05 - t * 0.55), tx = px + Math.cos(e) * L, ty = py + Math.sin(e) * L, nx = Math.cos(e + Math.PI / 2) * W, ny = Math.sin(e + Math.PI / 2) * W, mx = px + Math.cos(e) * L * 0.42, my = py + Math.sin(e) * L * 0.42;
        s += `<path d="M${P(px, py)}Q${P(mx + nx, my + ny)} ${P(tx, ty)}Q${P(mx - nx, my - ny)} ${P(px, py)}Z" fill="${q > 0 ? col : mix(col, '#000000', 0.16)}"/>`;
      }
    }
    return `${s}<path d="M${spine.map((p) => P(...p)).join('L')}" fill="none" stroke="${mix(col, '#ffffff', 0.24)}" stroke-width="${f(M * 0.003)}"/>`;
  };
  defs += ball('leS', mix(c.third, '#ffffff', 0.3), c.third, c.accent, 0.4, 0.3);
  out += `<circle cx="${f(w * (0.4 + r() * 0.2))}" cy="${f(h * 0.38)}" r="${f(M * 0.3)}" fill="url(#leS)"/>`;
  const sides = [[-0.04, 0.5, -0.5], [1.04, 0.46, -2.64], [-0.03, 0.86, -0.85], [1.03, 0.84, -2.3], [0.2, 1.04, -1.35], [0.82, 1.04, -1.78], [-0.04, 0.16, 0.25], [1.04, 0.14, 2.9]];
  for (let layer = 0; layer < 3; layer++) for (const [x, y, a] of sides) {
    if (layer < 2 && r() < 0.15) continue;
    const t = layer / 2, col = mix(mix(c.second, c.ground, 0.62 - t * 0.55), c.accent, r() < 0.2 ? 0.55 : r() * 0.16);
    out += frond(w * x, h * (y + (r() - 0.5) * 0.12), a + (r() - 0.5) * 0.5, M * (0.4 + r() * 0.17 + (y > 0.7 ? 0.1 : 0)), col, 24, (r() - 0.5) * 1.1);
  }
  return `<defs>${defs}</defs>${out}`;
};

/** A city in layers, with lit windows. */
const city: Draw = (w, h, c, r) => {
  const R = Math.min(w, h) * 0.2;
  let out = `<defs><linearGradient id="cyK" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${c.ground}"/><stop offset="0.75" stop-color="${mix(c.ground, c.second, 0.7)}"/><stop offset="1" stop-color="${mix(c.second, c.accent, 0.6)}"/></linearGradient>${ball('cyM', '#ffffff', c.third, c.accent)}</defs><rect width="${w}" height="${h}" fill="url(#cyK)"/><circle cx="${f(w * 0.68)}" cy="${f(h * 0.27)}" r="${f(R)}" fill="url(#cyM)"/>`;
  for (let L = 0; L < 4; L++) {
    const t = L / 3, col = mix(mix(c.second, c.accent, 0.35 - t * 0.3), dark(c.ground) ? c.ground : c.ink, 0.25 + t * 0.62); let x = -w * 0.03;
    while (x < w) {
      const bw = w * (0.05 + r() * 0.075), top = h * (0.36 + L * 0.085 + r() * 0.2 - (r() < 0.16 ? 0.12 : 0)), kind = r();
      out += `<path d="M${P(x, h)}L${P(x, top)}${kind < 0.2 ? `L${P(x + bw / 2, top - bw * 0.7)}L${P(x + bw, top)}` : kind < 0.36 ? `A${f(bw / 2)} ${f(bw / 2)} 0 0 1 ${P(x + bw, top)}` : kind < 0.52 ? `L${P(x + bw, top + bw * 0.5)}` : `L${P(x + bw, top)}`}L${P(x + bw, h)}Z" fill="${col}"/>`;
      if (kind > 0.88) out += `<path d="M${P(x + bw / 2, top)}V${f(top - h * 0.06)}" stroke="${col}" stroke-width="3"/>`;
      if (L > 0) { const q = w * 0.0085; for (let y = top + bw * 0.62; y < h; y += q * 2.3) for (let k = x + q; k < x + bw - q; k += q * 1.9) if (r() < 0.36) out += `<rect x="${f(k)}" y="${f(y)}" width="${f(q)}" height="${f(q * 1.25)}" fill="${r() < 0.2 ? c.accent : c.third}" opacity="${f(0.25 + r() * 0.7)}"/>`; }
      x += bw * (0.94 + r() * 0.22);
    }
  }
  return out;
};

/** Sound, drawn as rays around a record. */
const sound: Draw = (w, h, c, r) => {
  const cx = w / 2, cy = h * 0.42, R = Math.min(w, h) * 0.17, n = 168, p = [r() * 7, r() * 7, r() * 7]; let out = '';
  for (let ring = 0; ring < 2; ring++) for (let i = 0; i < n; i++) {
    const a = i / n * Math.PI * 2, v = Math.abs(Math.sin(a * 3 + p[0]) * 0.5 + Math.sin(a * 7 + p[1]) * 0.3 + Math.sin(a * 17 + p[2]) * 0.2), a0 = R * 1.22, e = a0 + R * (0.14 + v * (ring ? 1.1 : 2.1) + r() * 0.16);
    out += `<path d="M${P(cx + Math.cos(a) * a0, cy + Math.sin(a) * a0)}L${P(cx + Math.cos(a) * e, cy + Math.sin(a) * e)}" stroke="${ring ? mix(c.third, '#ffffff', 0.2) : mix(c.accent, c.second, (Math.sin(a + p[0]) + 1) / 2)}" stroke-width="${f(R * 0.026)}" stroke-linecap="round"/>`;
  }
  let grooves = ''; for (let i = 0; i < 20; i++) grooves += `<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(R * (0.42 + i * 0.034))}" opacity="${f(0.12 + (i % 4 === 0 ? 0.25 : 0))}"/>`;
  return `<defs><linearGradient id="soD" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${mix(c.ground, '#ffffff', 0.24)}"/><stop offset="0.5" stop-color="${mix(c.ground, '#000000', 0.5)}"/><stop offset="1" stop-color="${mix(c.ground, '#ffffff', 0.16)}"/></linearGradient>${ball('soL', mix(c.third, '#ffffff', 0.35), c.accent, mix(c.accent, '#000000', 0.45))}<radialGradient id="soG"><stop offset="0.2" stop-color="${c.second}" stop-opacity="0.5"/><stop offset="1" stop-color="${c.second}" stop-opacity="0"/></radialGradient></defs><circle cx="${f(cx)}" cy="${f(cy)}" r="${f(R * 4)}" fill="url(#soG)"/>${out}<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(R * 1.1)}" fill="url(#soD)"/><g fill="none" stroke="#ffffff" stroke-width="1.4">${grooves}</g><circle cx="${f(cx)}" cy="${f(cy)}" r="${f(R * 0.36)}" fill="url(#soL)"/><circle cx="${f(cx)}" cy="${f(cy)}" r="${f(R * 0.05)}" fill="${c.ground}"/>`;
};

/** A ball made only of dots of different size, as in print. */
const halftone: Draw = (w, h, c) => {
  const g = Math.min(w, h) / 46, R = Math.min(w, h) * 0.4, cx = w * 0.5, cy = h * 0.42, a = Math.PI / 5.2; let out = '';
  const D = Math.hypot(w, h) / 2 + g;
  for (let v = -D; v < D; v += g) for (let u = -D; u < D; u += g) {
    const x = cx + u * Math.cos(a) - v * Math.sin(a), y = cy + u * Math.sin(a) + v * Math.cos(a);
    if (x < -g || y < -g || x > w + g || y > h + g) continue;
    const X = (x - cx) / R, Y = (y - cy) / R, q = X * X + Y * Y; let s: number, col: string;
    if (q < 1) { const z = Math.sqrt(1 - q), l = Math.max(0, X * -0.5 + Y * -0.56 + z * 0.66); s = 0.2 + (1 - l) * 0.56; col = mix(c.accent, c.second, Math.min(1, (1 - l) * 1.05)); }
    else { const far = Math.min(1, (Math.sqrt(q) - 1) / 1.5), sh = Math.exp(-(((X - 0.42) / 0.95) ** 2 + ((Y - 1.12) / 0.2) ** 2)); s = 0.09 * (1 - far * 0.5) + sh * 0.5; col = sh > 0.12 ? c.ink : c.third; }
    out += `<circle cx="${f(x)}" cy="${f(y)}" r="${f(g * Math.min(0.72, s))}" fill="${col}"/>`;
  }
  return out;
};

/** A printed cloth: one tile of rings, rays and diamonds, in the poster's colours. ARO's own pattern. */
const cloth: Draw = (w, h, c, r) => {
  const n = w >= h ? 6 : 4, s = w / n, H = s / 2, petals = 12 + Math.floor(r() * 3) * 4, bg = [mix(c.second, c.ground, 0.15), c.accent];
  const tile = (k: number) => {
    let t = `<rect x="${f(-H - 0.6)}" y="${f(-H - 0.6)}" width="${f(s + 1.2)}" height="${f(s + 1.2)}" fill="${bg[k]}"/>`;
    for (const [x, y] of [[-H, -H], [H, -H], [-H, H], [H, H]]) for (const [q, col] of [[0.44, c.ink], [0.37, c.third], [0.27, bg[1 - k]], [0.15, c.ink], [0.08, c.third]] as [number, string][]) t += `<circle cx="${x}" cy="${y}" r="${f(s * q * 0.72)}" fill="${col}"/>`;
    t += `<circle r="${f(s * 0.36)}" fill="${c.ink}"/>`;
    for (let i = 0; i < petals; i++) t += `<path transform="rotate(${f(i * 360 / petals)})" d="M0 ${f(-s * 0.14)}Q${f(s * 0.045)} ${f(-s * 0.24)} 0 ${f(-s * 0.335)}Q${f(-s * 0.045)} ${f(-s * 0.24)} 0 ${f(-s * 0.14)}Z" fill="${i % 2 ? c.third : bg[1 - k]}"/>`;
    return `${t}<circle r="${f(s * 0.115)}" fill="${c.third}"/><circle r="${f(s * 0.07)}" fill="${bg[k]}"/><circle r="${f(s * 0.03)}" fill="${c.ink}"/>`;
  };
  let out = ''; const defs = `<defs>${[0, 1].map((k) => `<g id="cl${k}">${tile(k)}</g>`).join('')}<clipPath id="clC"><rect x="${f(-H - 0.6)}" y="${f(-H - 0.6)}" width="${f(s + 1.2)}" height="${f(s + 1.2)}"/></clipPath></defs>`;
  for (let y = 0; y * s < h; y++) for (let x = 0; x < n; x++) out += `<g transform="translate(${P(x * s + H, y * s + H)})"><use href="#cl${(x + y) % 2}" clip-path="url(#clC)"/></g>`;
  return defs + out;
};

/** Heights on a map. */
const contour: Draw = (w, h, c, r) => {
  const hills = Array.from({ length: 6 }, () => [r() * w, r() * h * 0.9, (0.16 + r() * 0.26) * Math.max(w, h), 0.5 + r() * 0.8]);
  const N = 90, M = Math.round(N * h / w), dx = w / N, dy = h / M, z = (x: number, y: number) => hills.reduce((a, [X, Y, S, A]) => a + A * Math.exp(-((x - X) ** 2 + (y - Y) ** 2) / (S * S)), 0);
  const g = Array.from({ length: M + 1 }, (_, j) => Array.from({ length: N + 1 }, (_, i) => z(i * dx, j * dy)));
  const top = Math.max(...g.flat()), levels = 34; let out = '';
  for (let l = 1; l < levels; l++) {
    const v = top * l / levels; let d = '';
    for (let j = 0; j < M; j++) for (let i = 0; i < N; i++) {
      const a = g[j][i], b = g[j][i + 1], e = g[j + 1][i + 1], q = g[j + 1][i], k: [number, number][] = [];
      if ((a < v) !== (b < v)) k.push([(i + (v - a) / (b - a)) * dx, j * dy]);
      if ((b < v) !== (e < v)) k.push([(i + 1) * dx, (j + (v - b) / (e - b)) * dy]);
      if ((q < v) !== (e < v)) k.push([(i + (v - q) / (e - q)) * dx, (j + 1) * dy]);
      if ((a < v) !== (q < v)) k.push([i * dx, (j + (v - a) / (q - a)) * dy]);
      for (let m = 0; m + 1 < k.length; m += 2) d += `M${P(...k[m])}L${P(...k[m + 1])}`;
    }
    const t = l / levels, main = l % 5 === 0;
    out += `<path d="${d}" stroke="${t > 0.8 ? c.accent : mix(c.second, c.third, t)}" stroke-width="${main ? 4.2 : 1.7}" opacity="${f(main ? 1 : 0.78)}"/>`;
  }
  return `<g fill="none" stroke-linecap="round">${out}</g>`;
};

/** A bed of open flowers with leaves between them. */
const flowers: Draw = (w, h, c, r) => {
  const M = Math.min(w, h), night = dark(c.ground), leaf = [mix(c.second, night ? c.ground : c.ink, 0.45), mix(c.second, c.third, 0.25)];
  const tints = [c.accent, mix(c.accent, c.third, 0.55), c.third, mix(c.accent, '#ffffff', 0.62), mix(c.second, '#ffffff', 0.3)];
  // One petal: broad at its end, with a small notch, folded along its middle.
  const petal = (len: number, wide: number) => `M0 0C${P(-wide * 0.5, -len * 0.28)} ${P(-wide * 0.78, -len * 0.86)} ${P(-wide * 0.2, -len)}Q${P(0, -len * 0.92)} ${P(wide * 0.2, -len)}C${P(wide * 0.78, -len * 0.86)} ${P(wide * 0.5, -len * 0.28)} 0 0Z`;
  let defs = tints.map((t, i) => `<radialGradient id="flP${i}" gradientUnits="userSpaceOnUse" cx="0" cy="0" r="100"><stop offset="0" stop-color="${mix(t, c.second, 0.62)}"/><stop offset="0.45" stop-color="${t}"/><stop offset="1" stop-color="${mix(t, '#ffffff', 0.42)}"/></radialGradient>`).join('');
  defs += `<path id="flA" d="${petal(100, 62)}"/><path id="flB" d="${petal(100, 88)}"/><radialGradient id="flS"><stop offset="0.35" stop-color="#000000" stop-opacity="${night ? 0.55 : 0.3}"/><stop offset="1" stop-color="#000000" stop-opacity="0"/></radialGradient>`;
  const bloom = (x: number, y: number, R: number, k: number) => {
    const n = 5 + Math.floor(r() * 3), broad = n < 7, turn = r() * 360, rows = 4; let s = `<circle cx="${f(x)}" cy="${f(y + R * 0.12)}" r="${f(R * 1.3)}" fill="url(#flS)"/><g transform="translate(${P(x, y)}) rotate(${f(turn)})">`;
    for (let q = 0; q < rows; q++) {
      const z = R / 100 * (1 - q * 0.215);
      for (let i = 0; i < n; i++) s += `<use href="#${broad ? 'flB' : 'flA'}" transform="rotate(${f((i + q * 0.5) * 360 / n + (r() - 0.5) * 9)}) scale(${(z * (0.94 + r() * 0.1)).toFixed(3)})" fill="url(#flP${k})" stroke="${mix(tints[k], c.second, 0.6)}" stroke-width="${f(1.1)}" stroke-opacity="0.55"/>`;
    }
    s += `<circle r="${f(R * 0.17)}" fill="${mix(c.second, '#000000', 0.35)}"/>`;
    for (let i = 0; i < 22; i++) { const a = i * 2.399, d = R * 0.032 * Math.sqrt(i) * 1.5; s += `<circle cx="${f(Math.cos(a) * d)}" cy="${f(Math.sin(a) * d)}" r="${f(R * 0.024)}" fill="${mix(c.third, '#ffffff', 0.25)}"/>`; }
    return `${s}</g>`;
  };
  const spots: [number, number, number][] = [];
  for (const [size, tries] of [[0.17, 90], [0.115, 260], [0.07, 700]] as const) for (let i = 0; i < tries; i++) {
    const R = M * size * (0.9 + r() * 0.2), x = -R * 0.3 + r() * (w + R * 0.6), y = -R * 0.3 + r() * (h + R * 0.6);
    if (spots.every(([a, b, q]) => Math.hypot(a - x, b - y) > (q + R) * 0.86)) spots.push([x, y, R]);
  }
  let under = '', over = '';
  for (const [x, y, R] of spots) for (let i = 0; i < 5; i++) {
    const L = R * (1.35 + r() * 0.5), W = L * 0.3, col = mix(leaf[0], leaf[1], r());
    under += `<g transform="translate(${P(x, y)}) rotate(${f(i * 72 + r() * 50)})"><path d="M0 0C${P(-W, -L * 0.4)} ${P(-W * 0.7, -L * 0.8)} ${P(0, -L)}C${P(W * 0.7, -L * 0.8)} ${P(W, -L * 0.4)} 0 0Z" fill="${col}"/><path d="M0 0C${P(W, -L * 0.4)} ${P(W * 0.7, -L * 0.8)} ${P(0, -L)}Z" fill="${mix(col, '#000000', 0.2)}"/><path d="M0 0V${f(-L * 0.94)}" stroke="${mix(col, '#ffffff', 0.3)}" stroke-width="${f(M * 0.0016)}"/></g>`;
  }
  spots.sort((a, b) => a[2] - b[2]).forEach(([x, y, R], i) => { over += bloom(x, y, R, (i * 2 + Math.floor(r() * 2)) % tints.length); });
  return `<defs>${defs}</defs><rect width="${w}" height="${h}" fill="${mix(leaf[0], night ? '#000000' : c.ink, 0.45)}"/>${under}${over}`;
};

/** Two wedding rings, one through the other, one with a stone. */
const rings: Draw = (w, h, c, r) => {
  const M = Math.min(w, h), wide = w > h * 1.7, cx = w * (wide ? 0.7 : 0.5), cy = h * 0.35, R = M * 0.2, T = R * 0.2, night = dark(c.ground);
  const metal = night || lum(c.accent) > 0.35 ? c.accent : mix(c.accent, c.third, 0.6);
  let soft = '';
  for (let i = 0; i < 46; i++) { const q = M * (0.008 + r() ** 2 * 0.06); soft += `<circle cx="${f(r() * w)}" cy="${f(r() * h * 0.86)}" r="${f(q)}" fill="${[c.third, c.accent, c.second][i % 3]}" opacity="${f2(0.06 + r() * (night ? 0.22 : 0.16))}"/>`; }
  // A round band: dark edges, its own colour, and a narrow light that runs along it.
  const band = (part = '') => {
    const e = (k: number, col: string, sw: number, o = 1) => `<ellipse rx="${f(R * k)}" ry="${f(R * k * 0.97)}" stroke="${col}" stroke-width="${f(sw)}" opacity="${o}"${part}/>`;
    return e(1, mix(metal, '#000000', 0.62), T) + e(1.004, mix(metal, '#000000', 0.32), T * 0.86) + e(1.012, metal, T * 0.62) + e(1.03, mix(metal, '#ffffff', 0.45), T * 0.28) + e(1.045, '#ffffff', T * 0.1, 0.9) + e(0.935, mix(metal, '#ffffff', 0.25), T * 0.07, 0.8);
  };
  const a = [cx - R * 0.62, cy + R * 0.1], b = [cx + R * 0.62, cy + R * 0.22], top = b[1] - R * 1.02, D = R * 0.36;
  const star = (x: number, y: number, s: number) => `<path d="M${P(x, y - s)}Q${P(x + s * 0.08, y - s * 0.08)} ${P(x + s, y)}Q${P(x + s * 0.08, y + s * 0.08)} ${P(x, y + s)}Q${P(x - s * 0.08, y + s * 0.08)} ${P(x - s, y)}Q${P(x - s * 0.08, y - s * 0.08)} ${P(x, y - s)}Z" fill="#ffffff"/>`;
  // The stone from the side: a flat top, a crown and a point.
  const pt = (x: number, y: number) => P(b[0] + x * D, top + y * D), glass = ['#ffffff', mix(c.third, '#ffffff', 0.72), mix(c.second, '#ffffff', 0.6), mix(c.second, '#ffffff', 0.84)];
  const facet = (k: number, ...q: [number, number][]) => `<path d="M${q.map(([x, y]) => pt(x, y)).join('L')}Z" fill="${glass[k]}" stroke="${mix(c.second, '#ffffff', 0.35)}" stroke-width="${f(D * 0.018)}"/>`;
  const stone = facet(0, [-0.55, -1.02], [0.55, -1.02], [0.34, -0.72], [-0.34, -0.72]) + facet(2, [-0.55, -1.02], [-1, -0.62], [-0.34, -0.72]) + facet(1, [0.55, -1.02], [1, -0.62], [0.34, -0.72]) + facet(3, [-0.34, -0.72], [0.34, -0.72], [0.4, -0.56], [-0.4, -0.56]) +
    facet(3, [-1, -0.62], [-0.34, -0.72], [-0.4, -0.56]) + facet(0, [1, -0.62], [0.34, -0.72], [0.4, -0.56]) + facet(0, [-1, -0.62], [-0.4, -0.56], [0, 0.28]) + facet(2, [-0.4, -0.56], [0.4, -0.56], [0, 0.28]) + facet(1, [0.4, -0.56], [1, -0.62], [0, 0.28]);
  const claw = [-1, 1].map((s) => `<path d="M${pt(s * 0.3, 0.42)}L${pt(s * 0.86, -0.58)}" stroke="${mix(metal, '#ffffff', 0.2)}" stroke-width="${f(D * 0.13)}" stroke-linecap="round"/>`).join('');
  return `<defs><radialGradient id="riG"><stop offset="0" stop-color="${mix(c.third, '#ffffff', 0.2)}" stop-opacity="${night ? 0.42 : 0.75}"/><stop offset="1" stop-color="${c.third}" stop-opacity="0"/></radialGradient><clipPath id="riC"><rect x="${f(-R * 1.3)}" y="${f(-R * 1.3)}" width="${f(R * 2.6)}" height="${f(R * 1.3)}"/></clipPath></defs>
<circle cx="${f(cx)}" cy="${f(cy)}" r="${f(M * 0.56)}" fill="url(#riG)"/>${soft}<g fill="none"><g transform="translate(${P(a[0], a[1])})">${band()}</g><g transform="translate(${P(b[0], b[1])})">${band()}</g>
<g transform="translate(${P(a[0], a[1])})" ><g clip-path="url(#riC)" transform="rotate(26)"><g transform="rotate(-26)">${band()}</g></g></g></g>${claw}${stone}${star(b[0] + D * 0.5, top - D * 0.95, D * 0.75)}${star(a[0] - R * 0.7, a[1] - R * 0.72, D * 0.5)}`;
};

/** Light behind a building, and the ground it stands on. */
const heaven = (id: string, w: number, h: number, c: Colours, x: number, y: number, y0: number, r: Rng) => {
  const night = dark(c.ground), M = Math.min(w, h); let rays = '', sky = '';
  for (let i = 0; i < 36; i++) { const a = i / 36 * Math.PI * 2 + r() * 0.05, d = 0.022 + r() * 0.05, L = Math.hypot(w, h); rays += `<path d="M${P(x, y)}L${P(x + Math.cos(a - d) * L, y + Math.sin(a - d) * L)}L${P(x + Math.cos(a + d) * L, y + Math.sin(a + d) * L)}Z"/>`; }
  if (night) for (let i = 0; i < 150; i++) sky += `<circle cx="${f(r() * w)}" cy="${f(r() * y0 * 0.9)}" r="${f(0.7 + r() ** 5 * 3.4)}" opacity="${f2(0.2 + r() * 0.7)}"/>`;
  return `<defs><radialGradient id="${id}G" gradientUnits="userSpaceOnUse" cx="${f(x)}" cy="${f(y)}" r="${f(M * 0.95)}"><stop offset="0" stop-color="${mix(c.third, '#ffffff', 0.45)}" stop-opacity="${night ? 0.85 : 1}"/><stop offset="0.28" stop-color="${mix(c.third, c.accent, 0.35)}" stop-opacity="${night ? 0.45 : 0.6}"/><stop offset="1" stop-color="${mix(c.second, c.ground, 0.3)}" stop-opacity="0"/></radialGradient>
<radialGradient id="${id}R" gradientUnits="userSpaceOnUse" cx="${f(x)}" cy="${f(y)}" r="${f(M * 0.85)}"><stop offset="0" stop-color="#ffffff" stop-opacity="${night ? 0.26 : 0.75}"/><stop offset="1" stop-color="#ffffff" stop-opacity="0"/></radialGradient></defs><rect width="${w}" height="${h}" fill="url(#${id}G)"/><g fill="url(#${id}R)">${rays}</g><g fill="${c.ink}">${sky}</g>`;
};
const hills = (w: number, h: number, y0: number, near: string, far: string, r: Rng) => [0, 1].map((k) => { const a = h * (0.05 - k * 0.022), p = r() * 6, y = y0 + (k - 0.75) * h * 0.035; let d = `M0 ${f(h)}L0 ${f(y)}`; for (let i = 0; i <= 24; i++) d += `L${P(w * i / 24, y - a * (0.5 + 0.5 * Math.sin(i / 24 * (5 + k * 2) + p)) * (k ? 0.5 : 1))}`; return `<path d="${d}L${P(w, h)}Z" fill="${k ? near : far}"/>`; });
/** A window or door with a round (or pointed) top. */
const arch = (x: number, y: number, bw: number, bh: number, pointed = false) => pointed
  ? `M${P(x - bw / 2, y)}V${f(y - bh + bw * 0.62)}Q${P(x - bw / 2, y - bh + bw * 0.2)} ${P(x, y - bh)}Q${P(x + bw / 2, y - bh + bw * 0.2)} ${P(x + bw / 2, y - bh + bw * 0.62)}V${f(y)}Z`
  : `M${P(x - bw / 2, y)}V${f(y - bh + bw / 2)}A${f(bw / 2)} ${f(bw / 2)} 0 0 1 ${P(x + bw / 2, y - bh + bw / 2)}V${f(y)}Z`;
const CROSS = (x: number, y: number, s: number) => `M${P(x - s * 0.09, y)}V${f(y - s * 0.56)}H${f(x - s * 0.3)}V${f(y - s * 0.74)}H${f(x - s * 0.09)}V${f(y - s)}H${f(x + s * 0.09)}V${f(y - s * 0.74)}H${f(x + s * 0.3)}V${f(y - s * 0.56)}H${f(x + s * 0.09)}V${f(y)}Z`;
const CRESCENT = (x: number, y: number, s: number) => `M${P(x + s * 0.3, y - s * 0.86)}A${f(s * 0.5)} ${f(s * 0.5)} 0 1 0 ${P(x + s * 0.3, y - s * 0.14)}A${f(s * 0.4)} ${f(s * 0.4)} 0 1 1 ${P(x + s * 0.3, y - s * 0.86)}Z`;

const church: Draw = (w, h, c, r) => {
  const wide = w > h * 1.7, x = w * (wide ? 0.7 : 0.5), y0 = h * (wide ? 0.88 : 0.56), H = Math.min(h * (wide ? 0.78 : 0.47), w * 0.72), night = dark(c.ground);
  const wall = night ? mix(c.second, c.ink, 0.42) : mix(c.ground, '#ffffff', 0.75), shade = mix(wall, c.second, 0.46), roof = mix(c.second, night ? '#000000' : c.ink, 0.25), glow = mix(c.third, '#ffffff', 0.35), deep = mix(shade, c.ink === '#121212' || !night ? c.ink : c.ground, 0.35);
  const u = H / 100, X = (n: number) => x + n * u, Y = (n: number) => y0 - n * u, poly = (col: string, ...q: number[][]) => `<path d="M${q.map(([a, b]) => P(X(a), Y(b))).join('L')}Z" fill="${col}"/>`;
  const win = (a: number, b: number, bw: number, bh: number) => `<path d="${arch(X(a), Y(b), bw * u * 1.4, bh * u * 1.1, true)}" fill="${deep}"/><path d="${arch(X(a), Y(b + 0.4), bw * u, bh * u, true)}" fill="url(#chW)"/><path d="M${P(X(a), Y(b + 0.4))}V${f(Y(b + bh))}M${P(X(a - bw / 2), Y(b + bh * 0.45))}H${f(X(a + bw / 2))}" stroke="${deep}" stroke-width="${f(u * 0.32)}"/>`;
  const line = (a: number, a2: number, b: number, t = 1) => `<rect x="${f(X(a))}" y="${f(Y(b))}" width="${f((a2 - a) * u)}" height="${f(t * u)}" fill="${mix(wall, '#ffffff', 0.4)}"/><rect x="${f(X(a))}" y="${f(Y(b) + t * u)}" width="${f((a2 - a) * u)}" height="${f(t * u * 0.6)}" fill="${shade}"/>`;
  // The hall behind the tower, its two roofs and its windows.
  let out = poly(wall, [-36, 0], [-36, 25], [0, 25], [0, 0]) + poly(shade, [0, 0], [0, 25], [36, 25], [36, 0]) + poly(roof, [-39, 24], [-24, 43], [0, 43], [0, 24]) + poly(mix(roof, '#000000', 0.25), [0, 24], [0, 43], [24, 43], [39, 24]);
  for (let i = 1; i < 7; i++) out += `<path d="M${P(X(-39 + i * 2.1), Y(24 + i * 2.7))}H${f(X(39 - i * 2.1))}" stroke="${mix(roof, '#ffffff', 0.18)}" stroke-width="${f(u * 0.22)}"/>`;
  for (const a of [-29, -20, 20, 29]) out += win(a, 6, 3.6, 13);
  // The tower: two sides, a clock window, the bells, the spire and the cross.
  out += poly(wall, [-13, 0], [-13, 58], [0, 58], [0, 0]) + poly(mix(wall, shade, 0.55), [0, 0], [0, 58], [13, 58], [13, 0]) + poly(mix(wall, '#ffffff', 0.25), [-15, 0], [-15, 30], [-13, 33], [-11, 30], [-11, 0]) + poly(shade, [11, 0], [11, 30], [13, 33], [15, 30], [15, 0]);
  out += line(-14.5, 14.5, 36) + line(-14.5, 14.5, 59.6, 1.6) + win(-5, 41, 4.4, 14) + win(5, 41, 4.4, 14);
  out += poly(mix(roof, '#ffffff', 0.12), [-15, 59.4], [0, 88], [0, 59.4]) + poly(mix(roof, '#000000', 0.28), [0, 59.4], [0, 88], [15, 59.4]);
  for (const [a, k] of [[-13.6, 1], [13.6, -1]] as const) out += poly(k > 0 ? mix(roof, '#ffffff', 0.2) : mix(roof, '#000000', 0.2), [a - 1.8, 59.6], [a, 69], [a + 1.8, 59.6]);
  out += `<circle cx="${f(X(0))}" cy="${f(Y(28))}" r="${f(u * 5.4)}" fill="${deep}"/><circle cx="${f(X(0))}" cy="${f(Y(28))}" r="${f(u * 4.6)}" fill="url(#chW)"/>`;
  for (let i = 0; i < 8; i++) { const a = i * Math.PI / 4; out += `<path d="M${P(X(0), Y(28))}L${P(X(0) + Math.cos(a) * u * 4.6, Y(28) + Math.sin(a) * u * 4.6)}" stroke="${deep}" stroke-width="${f(u * 0.34)}"/><circle cx="${f(X(0) + Math.cos(a + 0.39) * u * 3.3)}" cy="${f(Y(28) + Math.sin(a + 0.39) * u * 3.3)}" r="${f(u * 0.85)}" fill="none" stroke="${deep}" stroke-width="${f(u * 0.28)}"/>`; }
  out += `<circle cx="${f(X(0))}" cy="${f(Y(28))}" r="${f(u * 1.3)}" fill="${c.accent}"/><path d="${arch(X(0), Y(0), 11.5 * u, 19.5 * u, true)}" fill="${deep}"/><path d="${arch(X(0), Y(0), 9 * u, 17.6 * u, true)}" fill="url(#chW)"/><path d="M${P(X(0), Y(0))}V${f(Y(17.6))}" stroke="${deep}" stroke-width="${f(u * 0.4)}"/>`;
  out += `<path d="${CROSS(X(0), Y(87), 13 * u)}" fill="${night ? glow : c.accent}"/>`;
  const land = hills(w, h, y0, mix(c.ground, c.second, night ? 0.16 : 0.5), mix(c.ground, c.second, night ? 0.34 : 0.3), r);
  let trees = '';
  for (const s of [-1, 1]) for (let i = 0; i < 5; i++) { const a = X(s * (43 + i * 11 + r() * 5)), t = u * (24 - i * 2 + r() * 12), q = t * 0.15, base = y0 + u * (1 + r() * 2); trees += `<path d="M${P(a, base - t)}C${P(a + q * 1.5, base - t * 0.55)} ${P(a + q * 1.2, base - t * 0.05)} ${P(a, base)}C${P(a - q * 1.2, base - t * 0.05)} ${P(a - q * 1.5, base - t * 0.55)} ${P(a, base - t)}Z" fill="${mix(roof, c.ground, 0.12 + i * 0.09)}"/>`; }
  return `${heaven('ch', w, h, c, x, Y(93), y0, r)}<defs><linearGradient id="chW" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${mix(glow, c.accent, 0.35)}"/><stop offset="1" stop-color="${mix(glow, '#ffffff', 0.35)}"/></linearGradient></defs>${land[0]}${trees}${out}${land[1]}<path d="M${P(X(-4.5), y0)}L${P(X(4.5), y0)}L${P(X(26), h)}L${P(X(-26), h)}Z" fill="${mix(glow, c.ground, night ? 0.55 : 0.15)}" opacity="0.5"/>`;
};

const mosque: Draw = (w, h, c, r) => {
  const wide = w > h * 1.7, x = w * (wide ? 0.7 : 0.5), y0 = h * (wide ? 0.88 : 0.56), H = Math.min(h * (wide ? 0.74 : 0.45), w * 0.68), night = dark(c.ground);
  const wall = night ? mix(c.second, c.ink, 0.4) : mix(c.ground, '#ffffff', 0.75), shade = mix(wall, c.second, 0.5), glow = mix(c.third, '#ffffff', 0.35), deep = mix(shade, night ? c.ground : c.ink, 0.38), gold = night ? glow : c.accent;
  const u = H / 100, X = (n: number) => x + n * u, Y = (n: number) => y0 - n * u, box = (a: number, b: number, bw: number, bh: number, fill: string) => `<rect x="${f(X(a))}" y="${f(Y(b + bh))}" width="${f(bw * u)}" height="${f(bh * u)}" fill="${fill}"/>`;
  // A dome that swells a little before it closes, with its ribs, on a ring of windows.
  const dome = (a: number, b: number, R: number, ribs: number) => {
    const T = R * 1.42, at = (k: number) => `M${P(X(a), Y(b + T))}C${P(X(a + k * R * 0.3), Y(b + T * 0.88))} ${P(X(a + k * R * 1.2), Y(b + T * 0.62))} ${P(X(a + k * R), Y(b))}`;
    let s = `<path d="${at(1)}H${f(X(a - R))}C${P(X(a - R * 1.2), Y(b + T * 0.62))} ${P(X(a - R * 0.3), Y(b + T * 0.88))} ${P(X(a), Y(b + T))}Z" fill="url(#moD)"/>`;
    for (let i = 1; i < ribs; i++) s += `<path d="${at(Math.sin((i / ribs - 0.5) * Math.PI))}" fill="none" stroke="#ffffff" stroke-opacity="0.28" stroke-width="${f(u * 0.3)}"/>`;
    return `${s}<path d="M${P(X(a), Y(b + T + R * 0.3))}V${f(Y(b + T - 0.4))}" stroke="${gold}" stroke-width="${f(R * 0.05 * u)}"/><circle cx="${f(X(a))}" cy="${f(Y(b + T + R * 0.07))}" r="${f(R * 0.06 * u)}" fill="${gold}"/><path d="${CRESCENT(X(a), Y(b + T + R * 0.2), R * 0.42 * u)}" fill="${gold}"/>`;
  };
  const tower = (a: number, T: number, W: number) => {
    let s = box(a - W / 2, 0, W, T, 'url(#moM)');
    for (const q of [0.42, 0.7, 1]) s += `<path d="M${P(X(a - W * 0.5), Y(T * q - 3))}L${P(X(a - W * 0.95), Y(T * q))}H${f(X(a + W * 0.95))}L${P(X(a + W * 0.5), Y(T * q - 3))}Z" fill="${shade}"/>${box(a - W * 1.02, T * q, W * 2.04, 1.1, mix(wall, '#ffffff', 0.4))}`;
    for (const q of [0.2, 0.55, 0.84]) s += `<path d="${arch(X(a), Y(T * q - 3), W * 0.3 * u, 6 * u, true)}" fill="url(#moW)"/>`;
    s += box(a - W * 0.36, T + 1, W * 0.72, 7, 'url(#moM)') + `<path d="${arch(X(a), Y(T + 2), W * 0.3 * u, 4.6 * u, true)}" fill="url(#moW)"/>`;
    return s + dome(a, T + 8, W * 0.46, 5);
  };
  let out = tower(-54, 58, 5.6) + tower(54, 58, 5.6) + tower(-37, 76, 6.4) + tower(37, 76, 6.4);
  out += box(-46, 0, 92, 24, 'url(#moF)') + box(-47, 24, 94, 1.6, mix(wall, '#ffffff', 0.4)) + dome(-26, 25.6, 8, 8) + dome(26, 25.6, 8, 8);
  out += box(-21, 25, 42, 13, 'url(#moF)') + box(-22, 38, 44, 1.4, mix(wall, '#ffffff', 0.4));
  for (let i = -3; i <= 3; i++) out += `<path d="${arch(X(i * 5.4), Y(27.5), 2.8 * u, 8 * u, true)}" fill="url(#moW)"/>`;
  out += dome(0, 39.4, 20, 15);
  for (const a of [-39, -30, -21, 21, 30, 39]) out += `<path d="${arch(X(a), Y(0), 7.4 * u, 18 * u, true)}" fill="${deep}"/><path d="${arch(X(a), Y(0), 5.8 * u, 16.2 * u, true)}" fill="url(#moW)"/>`;
  out += box(-14, 0, 28, 31, 'url(#moF)') + box(-14.8, 31, 29.6, 1.3, mix(wall, '#ffffff', 0.4)) + `<path d="${arch(X(0), Y(0), 19 * u, 28 * u, true)}" fill="${deep}"/><path d="${arch(X(0), Y(0), 15.6 * u, 25 * u, true)}" fill="url(#moW)"/><path d="${arch(X(0), Y(0), 8 * u, 16 * u, true)}" fill="${mix(gold, deep, 0.42)}"/>`;
  // The building again in still water.
  const floor = mix(c.ground, c.second, night ? 0.2 : 0.35); let water = '';
  for (let i = 0; i < 34; i++) { const y = y0 + (h - y0) * (0.03 + 0.95 * (i / 34) ** 1.2); water += `<rect x="${f(r() * w * 0.5)}" y="${f(y)}" width="${f(w * (0.2 + r() * 0.5))}" height="${f(1 + i * 0.16)}" fill="${mix(floor, '#ffffff', 0.4)}" opacity="${f2(0.08 + r() * 0.16)}"/>`; }
  const far = hills(w, h, y0, floor, mix(c.ground, c.second, night ? 0.32 : 0.25), r)[0];
  return `${heaven('mo', w, h, c, x, Y(66), y0, r)}<defs><linearGradient id="moW" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${mix(glow, c.accent, 0.35)}"/><stop offset="1" stop-color="${mix(glow, '#ffffff', 0.35)}"/></linearGradient><linearGradient id="moF"><stop offset="0" stop-color="${wall}"/><stop offset="0.55" stop-color="${mix(wall, shade, 0.3)}"/><stop offset="1" stop-color="${shade}"/></linearGradient><linearGradient id="moM"><stop offset="0" stop-color="${mix(wall, shade, 0.4)}"/><stop offset="0.3" stop-color="${mix(wall, '#ffffff', 0.4)}"/><stop offset="1" stop-color="${mix(shade, '#000000', 0.12)}"/></linearGradient>${ball('moD', mix(c.accent, '#ffffff', 0.6), mix(c.accent, c.second, night ? 0.25 : 0.1), mix(c.second, '#000000', 0.4), 0.32, 0.3)}<clipPath id="moK"><rect y="${f(y0)}" width="${w}" height="${f(h - y0)}"/></clipPath></defs>
${far}${out}<rect y="${f(y0)}" width="${w}" height="${f(h - y0)}" fill="${floor}"/><g clip-path="url(#moK)" opacity="0.3"><g transform="translate(0 ${f(y0 * 2)}) scale(1 -1)">${out}</g></g>${water}`;
};

const f2 = (n: number) => String(Math.round(n * 100) / 100);

/** A small sign above the words. Signs of a faith are only used when the user names that faith (spec.ts, `honest`). */
export const MARKS: Record<string, { path: string; line?: boolean; about: string }> = {
  cross: { path: CROSS(50, 100, 100), about: 'a Christian cross' },
  crescent: { path: `${CRESCENT(56, 100, 100)}M78 36L82.1 46.3L93.2 47L84.7 54.2L87.4 64.9L78 59L68.6 64.9L71.3 54.2L62.8 47L73.9 46.3Z`, about: 'a crescent and a star' },
  rings: { path: 'M34 24a30 30 0 1 0 .01 0ZM66 24a30 30 0 1 0 .01 0Z', line: true, about: 'two wedding rings' },
  heart: { path: 'M50 92C16 66 4 48 4 31C4 15 16 6 28 6C38 6 46 12 50 21C54 12 62 6 72 6C84 6 96 15 96 31C96 48 84 66 50 92Z', about: 'a heart' },
  star: { path: 'M50 2L62.4 35.5L98 36.9L70 58.9L79.7 93.2L50 73.5L20.3 93.2L30 58.9L2 36.9L37.6 35.5Z', about: 'a star' },
  flower: { path: Array.from({ length: 8 }, (_, i) => { const a = i * Math.PI / 4, q = (d: number, e: number) => P(50 + Math.cos(a + e) * d, 50 + Math.sin(a + e) * d); return `M${q(11, 0)}C${q(28, -0.42)} ${q(46, -0.3)} ${q(49, 0)}C${q(46, 0.3)} ${q(28, 0.42)} ${q(11, 0)}Z`; }).join('') + 'M50 43a7 7 0 1 0 .01 0Z', about: 'a flower' },
};
export const mark = (name: string, colour: string, size: number): string => {
  const m = MARKS[name];
  return m ? `<svg class="mark" viewBox="${m.line ? '0 20 100 68' : '0 0 100 100'}" height="${f(size)}" width="${f(size * (m.line ? 100 / 68 : 1))}" aria-hidden="true"><path d="${m.path}" ${m.line ? `fill="none" stroke="${colour}" stroke-width="6"` : `fill="${colour}"`}/></svg>` : '';
};

/** Every picture ARO can draw, with the words that lead to it (also what the model reads). */
export const ART: Record<string, { draw: Draw; about: string; /** A pattern: no quiet place for words. */ full?: boolean; /** One thing in the middle. */ middle?: boolean; /** Others that suit the same subjects. */ near: string[] }> = {
  orbit: { draw: orbit, about: 'a lit planet with fine rings and stars: science, technology, future, big ideas', middle: true, near: ['contour', 'ribbon'] },
  ribbon: { draw: ribbon, about: 'flowing bands of hundreds of fine lines: elegance, fashion, wellness, launches, anything abstract', near: ['halftone', 'contour'] },
  horizon: { draw: horizon, about: 'a low sun over layered hills: travel, faith, summer, peace, stories', middle: true, near: ['contour', 'leaves'] },
  blocks: { draw: blocks, about: 'a strict grid of circles, quarters and stripes: design, school, architecture, children, culture', full: true, near: ['halftone', 'cloth'] },
  crystal: { draw: crystal, about: 'a cut jewel from above with rays of light: luxury, jewellery, prizes, strength', middle: true, near: ['ribbon', 'orbit'] },
  circuit: { draw: circuit, about: 'a chip and its copper tracks: electronics, computers, hackathons, AI', middle: true, near: ['orbit', 'contour'] },
  leaves: { draw: leaves, about: 'layered palm fronds before a sun: food, farming, nature, beauty, weddings', near: ['cloth', 'horizon'] },
  city: { draw: city, about: 'a skyline with lit windows: property, business, night life, crime novels', near: ['halftone', 'ribbon'] },
  sound: { draw: sound, about: 'a record with sound waves around it: concerts, parties, podcasts, music', middle: true, near: ['ribbon', 'city'] },
  halftone: { draw: halftone, about: 'a ball made of printed dots: sport, sales, comics, bold news', middle: true, near: ['blocks', 'ribbon'] },
  cloth: { draw: cloth, about: 'a printed cloth of rings and petals: African culture, fashion, food, festivals, family', full: true, near: ['leaves', 'blocks'] },
  flowers: { draw: flowers, about: 'a bed of open flowers and leaves: weddings, engagements, birthdays, mothers, beauty', full: true, near: ['leaves', 'cloth'] },
  rings: { draw: rings, about: 'two wedding rings, one with a stone: weddings, engagements, anniversaries', middle: true, near: ['flowers', 'crystal'] },
  church: { draw: church, about: 'a church with a tower and a cross in the light: Christian weddings, services, Easter, Christmas; only if the user speaks of church or Christian faith', middle: true, near: ['horizon', 'flowers'] },
  mosque: { draw: mosque, about: 'a mosque with a dome and minarets beside still water: nikah, Eid, Ramadan, lectures; only if the user speaks of a mosque or Muslim faith', middle: true, near: ['horizon', 'flowers'] },
  contour: { draw: contour, about: 'height lines of a map: hiking, geography, surveying, exploring, science', near: ['horizon', 'orbit'] },
};
export type ArtName = keyof typeof ART;

export function art(name: string, w: number, h: number, colours: Colours, seed: string): string {
  const a = ART[name] ?? ART.ribbon;
  return `<svg xmlns="http://www.w3.org/2000/svg" class="art" viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" preserveAspectRatio="xMidYMid slice" aria-hidden="true">${a.draw(w, h, colours, rng(seed))}</svg>`;
}
