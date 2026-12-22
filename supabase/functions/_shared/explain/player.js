// ARO's design visualization player (docs/DESIGN_VISUALIZATION.md). It draws one compiled explanation (scene.ts) as a pure
// function of time: the same second always gives the same picture. So the website, the app and the MP4 renderer all run this
// one file, playing costs nothing, and a changed scene leaves every other frame as it was.
// No library, no network. Change this file, then run scripts/build_explain_player.ts.
(function () {
  'use strict';
  const film = JSON.parse(document.getElementById('aro-film').textContent);
  const video = film.mode === 'video';
  const canvas = document.getElementById('stage');
  const ctx = canvas.getContext('2d');
  const FONT = "'Inter Tight', system-ui, -apple-system, 'Segoe UI', Roboto, 'Noto Sans', sans-serif";
  const MONO = "'IBM Plex Mono', ui-monospace, Menlo, Consolas, 'Noto Sans Mono', monospace";
  const C = film.theme === 'light'
    ? { bg: '#F5F8F5', bg2: '#E6EEE7', plate: '#DDE8DE', plate2: '#C3D3C6', dot: '#B7C8BA', ink: '#0F1F14', soft: '#4B5F50', faint: '#8A9C8E', line: '#7E9384', body: '#FFFFFF', side: '#C9D6CC', card: '#FFFFFF', edge: '#CBD8CD', good: '#0B7A35', bad: '#B3261E',
        compute: '#15803D', memory: '#1F6FB5', control: '#A86400', io: '#0F7C74', power: '#C2410C', analog: '#8A3FA0', plain: '#5F7365' }
    : { bg: '#0B110D', bg2: '#131D16', plate: '#18241B', plate2: '#0E1711', dot: '#2B3C30', ink: '#F0F6F1', soft: '#A9BBAD', faint: '#6C8072', line: '#6E8776', body: '#202E24', side: '#0F1812', card: '#17221A', edge: '#2E4034', good: '#5ED584', bad: '#FF8A80',
        compute: '#4FCB79', memory: '#5AA9EE', control: '#E8B04A', io: '#45C6B8', power: '#F08457', analog: '#C98BDD', plain: '#93A89A' };
  const parts = film.parts, links = film.links, scenes = film.scenes;
  const byId = {}, linkById = {};
  parts.forEach((p) => { byId[p.id] = p; });
  links.forEach((l) => { linkById[l.id] = l; });
  const starts = [];
  let total = 0;
  scenes.forEach((s) => { starts.push(total); total += s.seconds; });

  const clamp = (x, a, b) => Math.max(a, Math.min(b, x));
  const ease = (x) => { x = clamp(x, 0, 1); return x * x * (3 - 2 * x); };
  const out = (x) => 1 - Math.pow(1 - clamp(x, 0, 1), 3);
  const mix = (a, b, k) => a + (b - a) * k;
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16));
  const blend = (a, b, k) => { const x = rgb(a), y = rgb(b); return 'rgb(' + x.map((v, i) => Math.round(mix(v, y[i], k))).join(',') + ')'; };
  const alpha = (h, a) => { const c = rgb(h); return 'rgba(' + c.join(',') + ',' + a + ')'; };
  const round = (c, x, y, w, h, r) => { c.beginPath(); c.roundRect(x, y, w, h, Math.min(r, w / 2, h / 2)); };

  // ------------------------------------------------------------------------------------------------ what happens when
  const DRAWN = (s) => !s.wave && !s.plot && !s.result;
  const appear = {}, order = [];
  scenes.forEach((s, i) => (s.show || []).forEach((id, k) => {
    if (byId[id] && appear[id] === undefined) { appear[id] = starts[i] + (i === 0 ? 0.15 : 0.35) + Math.min(k, 9) * 0.13; order.push(id); }
  }));
  const linkAt = {};
  links.forEach((l) => { if (appear[l.from] !== undefined && appear[l.to] !== undefined) linkAt[l.id] = Math.max(appear[l.from], appear[l.to]) + 0.4; });

  /** When each step of a scene's flow runs: after the parts have landed, and the last one with time to read it. */
  function beats(i) {
    const s = scenes[i];
    const steps = Math.max(0, ...(s.flows || []).map((f) => f.step), ...(s.set || []).map((f) => f.step));
    const landed = Math.max(starts[i] + 0.5, ...(s.show || []).map((id) => (appear[id] >= starts[i] ? appear[id] + 0.75 : 0)));
    const end = starts[i] + s.seconds - 0.7;
    const each = steps ? clamp((end - landed) / steps, 0.35, 1.5) : 0;
    return { from: landed, each, steps };
  }
  const beat = scenes.map((_, i) => beats(i));
  /** The value a part shows at a moment, and since when. */
  const values = {};
  scenes.forEach((s, i) => (s.set || []).forEach((v) => {
    (values[v.part] = values[v.part] || []).push({ at: beat[i].from + v.step * beat[i].each - beat[i].each * 0.12, text: v.text });
  }));
  Object.values(values).forEach((l) => l.sort((a, b) => a.at - b.at));
  const valueAt = (id, t) => { let v = null; for (const x of values[id] || []) if (x.at <= t) v = x; return v; };

  function sceneAt(t) { let i = scenes.length - 1; while (i > 0 && t < starts[i]) i--; return i; }
  const focusOf = (s) => ((s.focus || []).length ? s.focus : null);

  // ------------------------------------------------------------------------------------------------------- the camera
  let W = 1920, H = 1080, U = 1;
  let area = { x: 0, y: 0, w: W, h: H };
  const orbit = { yaw: 0, pitch: 0 };
  const VIEWS = { plan: [0, Math.PI / 2], depth: [-0.2, 0.86] };
  const project = (cam, x, y, z) => {
    const X = x * cam.ca - y * cam.sa, Y = (x * cam.sa + y * cam.ca) * cam.se - z * cam.ce;
    return [area.x + area.w / 2 + (X - cam.x) * cam.k, area.y + area.h / 2 + (Y - cam.y) * cam.k];
  };
  const angles = (yaw, pitch) => ({ ca: Math.cos(yaw), sa: Math.sin(yaw), se: Math.sin(pitch), ce: Math.cos(pitch) });

  function frameFor(i, yaw, pitch) {
    // A scene that shows a chart keeps the camera where it was.
    while (i > 0 && !DRAWN(scenes[i])) i--;
    const s = scenes[i];
    const seen = parts.filter((p) => appear[p.id] !== undefined && appear[p.id] < starts[i] + s.seconds);
    let on = s.focus && s.focus.length && s.zoom !== false ? s.focus.map((id) => byId[id]).filter(Boolean) : seen;
    if (!on.length) on = seen.length ? seen : parts;
    const c = angles(yaw, pitch);
    let a = Infinity, b = Infinity, d = -Infinity, e = -Infinity;
    const add = (x, y, z) => {
      const X = x * c.ca - y * c.sa, Y = (x * c.sa + y * c.ca) * c.se - z * c.ce;
      a = Math.min(a, X); d = Math.max(d, X); b = Math.min(b, Y); e = Math.max(e, Y);
    };
    on.forEach((p) => { for (const x of [p.x, p.x + p.w]) for (const y of [p.y, p.y + p.d]) { add(x, y, p.z); add(x, y, p.z + p.h); } });
    const ids = {}; on.forEach((p) => { ids[p.id] = 1; });
    links.forEach((l) => { if (ids[l.from] && ids[l.to]) l.path.forEach((q) => add(q[0], q[1], film.floor)); });
    // The whole picture has its ground in view as well.
    if (on.length === parts.filter((p) => !p.plate).length) parts.filter((p) => p.plate).forEach((p) => { for (const x of [p.x, p.x + p.w]) for (const y of [p.y, p.y + p.d]) add(x, y, p.z); });
    const pad = on === seen ? 0.35 : 0.9;
    const k = Math.min(area.w / (d - a + 2 * pad), area.h / (e - b + 2 * pad), 150 * U);
    return { x: (a + d) / 2, y: (b + e) / 2, k };
  }

  function cameraAt(t) {
    const i = sceneAt(t);
    const view = (n) => { let j = n; while (j > 0 && !DRAWN(scenes[j])) j--; return VIEWS[scenes[j].view] || VIEWS.depth; };
    const now = view(i), then = view(Math.max(0, i - 1));
    const m = i === 0 ? 1 : ease((t - starts[i]) / Math.min(1.1, scenes[i].seconds * 0.45));
    const drift = Math.sin((t / Math.max(total, 1)) * Math.PI * 2) * 0.035;
    const lean = Math.cos(mix(then[1], now[1], m));
    const yaw = mix(then[0], now[0], m) + (drift + orbit.yaw) * (lean > 0.05 ? 1 : 0), pitch = clamp(mix(then[1], now[1], m) + orbit.pitch, 0.35, Math.PI / 2);
    const A = frameFor(Math.max(0, i - 1), yaw, pitch), B = frameFor(i, yaw, pitch);
    // Between two places it steps back a little, so the viewer keeps the overview.
    const far = Math.hypot(A.x - B.x, A.y - B.y) * Math.min(A.k, B.k) / Math.max(area.w, 1);
    const k = Math.exp(mix(Math.log(A.k), Math.log(B.k), m)) * (1 - Math.min(0.18, far * 0.3) * Math.sin(Math.PI * m));
    return Object.assign(angles(yaw, pitch), { x: mix(A.x, B.x, m), y: mix(A.y, B.y, m), k, lean });
  }

  // --------------------------------------------------------------------------------------------------------- drawing
  function flat(cam, x, y, z) { // draw on the plane at height z: the unit is one grid step
    const o = project(cam, x, y, z);
    ctx.transform(cam.ca * cam.k, cam.sa * cam.se * cam.k, -cam.sa * cam.k, cam.ca * cam.se * cam.k, o[0], o[1]);
  }
  const outline = (w, d, r) => {
    const pts = [], n = 5;
    for (const [cx, cy, a] of [[w - r, r, -Math.PI / 2], [w - r, d - r, 0], [r, d - r, Math.PI / 2], [r, r, Math.PI]]) {
      for (let i = 0; i <= n; i++) { const q = a + (Math.PI / 2) * (i / n); pts.push([cx + r * Math.cos(q), cy + r * Math.sin(q)]); }
    }
    return pts;
  };
  const poly = (pts) => { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1]))); ctx.closePath(); };

  function fitted(text, size, weight, family, width) {
    ctx.font = weight + ' ' + size + 'px ' + family;
    const w = ctx.measureText(text).width;
    return w > width ? size * (width / w) : size;
  }
  /** One or two lines, whichever lets the letters be larger. */
  function lines(text, size, weight, family, width) {
    const one = fitted(text, size, weight, family, width);
    const words = text.split(' ');
    if (one >= size * 0.92 || words.length < 2) return { rows: [text], size: one };
    let best = null;
    for (let i = 1; i < words.length; i++) {
      const rows = [words.slice(0, i).join(' '), words.slice(i).join(' ')];
      const s = Math.min(...rows.map((r) => fitted(r, size, weight, family, width)));
      if (!best || s > best.size) best = { rows, size: s };
    }
    return best.size > one * 1.15 ? best : { rows: [text], size: one };
  }

  function drawPlate(cam, p, a) {
    const r = 0.35;
    box(cam, Object.assign({}, p, { r }), a, C.plate, C.plate2, 1, C.edge);
    ctx.save();
    flat(cam, p.x, p.y, p.z + p.h);
    ctx.globalAlpha = a * 0.8;
    ctx.fillStyle = C.dot;
    const n = 1;
    for (let x = n / 2; x < p.w; x += n) for (let y = n / 2; y < p.d; y += n) { ctx.beginPath(); ctx.arc(x, y, 0.028, 0, 7); ctx.fill(); }
    if (p.label) {
      ctx.fillStyle = C.faint; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
      ctx.scale(0.01, 0.01);
      ctx.font = '600 26px ' + FONT;
      ctx.fillText(p.label, 34, p.d * 100 - 20);
    }
    ctx.restore();
  }

  function box(cam, p, a, top, side, bright, edge, lift) {
    const z = p.z + (lift || 0), pts = outline(p.w, p.d, Math.min(p.r || 0.16, p.w / 2, p.d / 2));
    ctx.save();
    ctx.globalAlpha = a;
    if (cam.lean > 0.04) {
      const up = pts.map((q) => project(cam, p.x + q[0], p.y + q[1], z + p.h)), low = pts.map((q) => project(cam, p.x + q[0], p.y + q[1], z));
      for (let i = 0; i < pts.length; i++) {
        const j = (i + 1) % pts.length;
        const nx = pts[j][1] - pts[i][1], ny = pts[i][0] - pts[j][0], l = Math.hypot(nx, ny) || 1;
        if ((nx * cam.sa + ny * cam.ca) / l <= -0.02) continue;
        const shade = clamp(0.35 + 0.55 * ((nx * -0.35 + ny * 0.75) / l), 0, 1);
        const q = [up[i], up[j], low[j], low[i]];
        poly(q);
        ctx.fillStyle = blend(side, top, 0.08 + shade * 0.42);
        ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 0.8;
        ctx.fill(); ctx.stroke();
      }
    }
    const face = pts.map((q) => project(cam, p.x + q[0], p.y + q[1], z + p.h));
    poly(face);
    ctx.fillStyle = top; ctx.fill();
    ctx.strokeStyle = edge; ctx.lineWidth = Math.max(1, 0.03 * cam.k * bright); ctx.lineJoin = 'round'; ctx.stroke();
    ctx.restore();
  }

  function shadow(cam, p, a, lift) {
    if (cam.lean < 0.04) return;
    ctx.save();
    ctx.fillStyle = '#000';
    for (let i = 0; i < 4; i++) {
      const g = 0.05 + i * 0.09 + lift * 0.1;
      ctx.globalAlpha = a * (film.theme === 'light' ? 0.035 : 0.13) * (1 - lift * 0.5);
      poly(outline(p.w + 2 * g, p.d + 2 * g, 0.2 + g).map((q) => project(cam, p.x - g + q[0] + 0.12, p.y - g + q[1] + 0.12, p.z)));
      ctx.fill();
    }
    ctx.restore();
  }

  function drawPart(cam, p, t, on) {
    const k = out((t - appear[p.id]) / 0.65);
    if (k <= 0) return;
    const lift = (1 - k) * 0.9, tone = C[p.kind] || C.plain;
    const v = valueAt(p.id, t);
    const hot = v ? Math.max(0, 1 - (t - v.at) / 0.9) : 0;
    const a = k * mix(0.42, 1, on);
    shadow(cam, p, a, lift);
    box(cam, p, a, blend(C.body, tone, (film.theme === 'light' ? 0.1 : 0.16) + 0.1 * on + 0.22 * hot), blend(C.side, tone, 0.3), 1 + on * 0.5 + hot, blend(C.edge, tone, 0.35 + 0.65 * on), lift);
    // Words lie on the top face, so they turn with the part.
    ctx.save();
    flat(cam, p.x, p.y, p.z + p.h + lift);
    ctx.scale(0.01, 0.01);
    ctx.globalAlpha = a;
    const w = p.w * 100, h = p.d * 100, inner = w - 28;
    const has = (values[p.id] || []).length > 0;
    const tall = h >= 150;
    const name = lines(p.label, Math.min(46, h * 0.3), 650, FONT, inner);
    const sub = p.sub && tall ? { size: fitted(p.sub, Math.min(24, name.size * 0.6), 500, FONT, inner), text: p.sub } : null;
    const vs = has ? Math.min(42, h * 0.27) : 0;
    const height = name.rows.length * name.size * 1.08 + (sub ? sub.size * 1.5 : 0) + (has ? vs * 1.55 : 0);
    // All of it stays on the part, whatever has to be said.
    const fit = Math.min(1, (h - 16) / height);
    ctx.translate(w / 2, h / 2); ctx.scale(fit, fit); ctx.translate(-w / 2, -h / 2);
    let y = (h - height) / 2;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = C.ink;
    ctx.font = '650 ' + name.size + 'px ' + FONT;
    name.rows.forEach((r) => { ctx.fillText(r, w / 2, y + name.size * 0.56); y += name.size * 1.08; });
    if (sub) { ctx.fillStyle = C.soft; ctx.font = '500 ' + sub.size + 'px ' + FONT; ctx.fillText(sub.text, w / 2, y + sub.size * 0.75); y += sub.size * 1.5; }
    if (has && v) {
      const text = v.text;
      const size = fitted(text, vs, 600, MONO, inner - 24);
      ctx.font = '600 ' + size + 'px ' + MONO;
      const bw = Math.min(inner, Math.max(ctx.measureText(text).width + 30, 70));
      round(ctx, (w - bw) / 2, y + vs * 0.22, bw, vs * 1.3, 8);
      ctx.fillStyle = film.theme === 'light' ? blend('#FFFFFF', tone, 0.05 + 0.2 * hot) : blend('#060A07', tone, 0.05 + 0.3 * hot); ctx.fill();
      ctx.strokeStyle = alpha(tone, 0.35 + 0.6 * hot); ctx.lineWidth = 1.6; ctx.stroke();
      ctx.fillStyle = C.ink;
      ctx.fillText(text, w / 2, y + vs * 0.9);
    }
    ctx.restore();
  }

  const lengthOf = (path) => path.slice(1).reduce((n, q, i) => n + Math.hypot(q[0] - path[i][0], q[1] - path[i][1]), 0);
  function pointAt(path, far) {
    for (let i = 1; i < path.length; i++) {
      const l = Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]);
      if (far <= l || i === path.length - 1) { const k = l ? clamp(far / l, 0, 1) : 0; return { x: mix(path[i - 1][0], path[i][0], k), y: mix(path[i - 1][1], path[i][1], k), i }; }
      far -= l;
    }
    return { x: path[0][0], y: path[0][1], i: 1 };
  }
  function stretch(cam, path, from, to, z) { // the part of a path between two distances, corners rounded
    const pts = [pointAt(path, from)];
    let far = 0;
    for (let i = 1; i < path.length - 1; i++) { far += Math.hypot(path[i][0] - path[i - 1][0], path[i][1] - path[i - 1][1]); if (far > from && far < to) pts.push({ x: path[i][0], y: path[i][1] }); }
    pts.push(pointAt(path, to));
    const q = pts.map((p) => project(cam, p.x, p.y, z));
    ctx.beginPath(); ctx.moveTo(q[0][0], q[0][1]);
    for (let i = 1; i < q.length - 1; i++) ctx.arcTo(q[i][0], q[i][1], q[i + 1][0], q[i + 1][1], Math.min(0.22 * cam.k, Math.hypot(q[i][0] - q[i - 1][0], q[i][1] - q[i - 1][1]) / 2, Math.hypot(q[i + 1][0] - q[i][0], q[i + 1][1] - q[i][1]) / 2));
    const z1 = q[q.length - 1]; ctx.lineTo(z1[0], z1[1]);
  }

  function drawLink(cam, l, t, on, i) {
    const k = ease((t - linkAt[l.id]) / 0.7);
    if (!(k > 0)) return;
    const z = film.floor + 0.02, whole = lengthOf(l.path);
    const wide = Math.max(1.4, (0.035 + 0.012 * Math.log2(Math.max(1, l.bits || 1))) * cam.k);
    ctx.save();
    ctx.lineCap = 'round'; ctx.lineJoin = 'round';
    ctx.globalAlpha = mix(0.3, 0.95, on);
    ctx.strokeStyle = l.kind === 'power' ? blend(C.line, C.power, 0.55) : C.line;
    ctx.lineWidth = wide;
    if (l.kind === 'control') ctx.setLineDash([0.16 * cam.k, 0.12 * cam.k]);
    stretch(cam, l.path, 0, whole * k, z); ctx.stroke();
    ctx.setLineDash([]);
    if (k > 0.98) arrow(cam, l, z, wide, l.both);
    ctx.restore();
    void i;
  }
  function arrow(cam, l, z, wide, both) {
    const tip = (path) => {
      const n = path.length, a = path[n - 2], b = path[n - 1], d = Math.hypot(b[0] - a[0], b[1] - a[1]) || 1;
      const ux = (b[0] - a[0]) / d, uy = (b[1] - a[1]) / d, s = Math.max(0.17, (wide / cam.k) * 2.4);
      poly([[b[0], b[1]], [b[0] - ux * s * 1.25 - uy * s * 0.62, b[1] - uy * s * 1.25 + ux * s * 0.62], [b[0] - ux * s * 1.25 + uy * s * 0.62, b[1] - uy * s * 1.25 - ux * s * 0.62]].map((q) => project(cam, q[0], q[1], z)));
      ctx.fillStyle = ctx.strokeStyle; ctx.fill();
    };
    tip(l.path); if (both) tip(l.path.slice().reverse());
  }

  /** What moves along the wires now. */
  function drawFlows(cam, t, i) {
    const s = scenes[i], b = beat[i];
    const tags = [];
    (s.flows || []).forEach((f) => {
      const l = linkById[f.link];
      if (!l) return;
      const from = b.from + (f.step - 1) * b.each, u = (t - from) / (b.each * 0.82);
      if (u <= 0 || t > starts[i] + s.seconds) return;
      const path = f.back ? l.path.slice().reverse() : l.path, whole = lengthOf(path), z = film.floor + 0.03;
      const tone = C[(byId[f.back ? l.to : l.from] || {}).kind] || C.compute;
      const fade = u > 1 ? Math.max(0, 1 - (u - 1) / 0.9) : 1;
      if (fade <= 0) return;
      const head = whole * ease(Math.min(u, 1)), tail = u > 1 ? 0 : Math.max(0, head - Math.max(1.2, whole * 0.55));
      ctx.save(); ctx.lineCap = 'round'; ctx.lineJoin = 'round';
      for (const [w, a] of [[0.34, 0.12], [0.2, 0.22], [0.09, 1]]) {
        ctx.strokeStyle = alpha(tone, a * fade); ctx.lineWidth = Math.max(2, w * cam.k);
        stretch(cam, path, tail, head, z); ctx.stroke();
      }
      ctx.restore();
      if (u <= 1.02) { const p = pointAt(path, head); tags.push({ p, text: f.value || '', tone, k: Math.min(1, u * 6) * (u > 0.93 ? Math.max(0, (1.02 - u) / 0.09) : 1) }); }
    });
    return tags;
  }
  function drawTags(cam, tags) {
    const taken = [];
    tags.forEach((g) => {
      const q = project(cam, g.p.x, g.p.y, film.floor + 0.03);
      ctx.save(); ctx.globalAlpha = g.k;
      ctx.fillStyle = g.tone; ctx.beginPath(); ctx.arc(q[0], q[1], Math.max(4, 0.11 * cam.k), 0, 7); ctx.fill();
      if (g.text) {
        const size = clamp(0.32 * cam.k, 14 * U, 34 * U);
        ctx.font = '650 ' + size + 'px ' + MONO;
        const w = ctx.measureText(g.text).width + size * 1.1, h = size * 1.7, gap = Math.max(14 * U, 0.42 * cam.k);
        const over = (y) => taken.some((o) => Math.abs(o[0] - q[0]) < (o[2] + w) / 2 + 6 * U && Math.abs(o[1] - y) < h + 4 * U);
        const y = over(q[1] - h - gap) ? q[1] + gap : q[1] - h - gap;
        taken.push([q[0], y, w]);
        ctx.strokeStyle = g.tone; ctx.lineWidth = 2 * U; ctx.beginPath(); ctx.moveTo(q[0], q[1]); ctx.lineTo(q[0], y > q[1] ? y : y + h); ctx.stroke();
        round(ctx, q[0] - w / 2, y, w, h, h * 0.28); ctx.fillStyle = C.card; ctx.fill(); ctx.stroke();
        ctx.fillStyle = C.ink; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText(g.text, q[0], y + h * 0.53);
      }
      ctx.restore();
    });
  }
  function drawWidths(cam, t, s, on) {
    const size = clamp(0.2 * cam.k, 12 * U, 22 * U);
    ctx.save(); ctx.font = '600 ' + size + 'px ' + FONT; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    const taken = [];
    links.forEach((l) => {
      if (!l.label || !(on(l.from) > 0.9 && on(l.to) > 0.9) || !focusOf(s)) return;
      const k = ease((t - linkAt[l.id] - 0.5) / 0.4);
      if (!(k > 0)) return;
      let long = 1;
      for (let i = 1; i < l.path.length; i++) if (lengthOf([l.path[i - 1], l.path[i]]) > lengthOf([l.path[long - 1], l.path[long]])) long = i;
      const a = l.path[long - 1], b = l.path[long];
      const q = project(cam, (a[0] + b[0]) / 2, (a[1] + b[1]) / 2, film.floor), w = ctx.measureText(l.label).width + size;
      const pa = project(cam, a[0], a[1], 0), pb = project(cam, b[0], b[1], 0);
      if (Math.hypot(pa[0] - pb[0], pa[1] - pb[1]) < w * 1.15 || taken.some((o) => Math.abs(o[0] - q[0]) < (o[2] + w) / 2 && Math.abs(o[1] - q[1]) < size * 1.7)) return;
      taken.push([q[0], q[1], w]);
      ctx.globalAlpha = k; round(ctx, q[0] - w / 2, q[1] - size * 0.8, w, size * 1.6, size * 0.8);
      ctx.fillStyle = C.plate; ctx.fill(); ctx.fillStyle = C.soft; ctx.fillText(l.label, q[0], q[1] + size * 0.05);
    });
    ctx.restore();
  }

  // --------------------------------------------------------------------------------------------- measured and checked
  const nice = (v, unit) => {
    const a = Math.abs(v);
    if (!unit || unit === 'dB' || unit === '°' || a === 0) return String(+v.toPrecision(4)) + (unit ? ' ' + unit : '');
    const [m, p] = [[1e9, 'G'], [1e6, 'M'], [1e3, 'k'], [1, ''], [1e-3, 'm'], [1e-6, 'µ'], [1e-9, 'n'], [1e-12, 'p'], [1e-15, 'f']].find(([m]) => a >= m * 0.9999) || [1e-15, 'f'];
    return +(v / m).toPrecision(4) + ' ' + p + unit;
  };
  const ticks = (lo, hi, n) => {
    let step = Math.pow(10, Math.floor(Math.log10((hi - lo) / n)));
    step *= [1, 2, 5, 10].find((m) => (hi - lo) / (step * m) <= n) || 10;
    const o = [];
    for (let v = Math.ceil(lo / step - 1e-9) * step; v <= hi + step * 1e-9; v += step) o.push(v);
    return o;
  };
  function card(a, r) { ctx.save(); ctx.globalAlpha = a; round(ctx, r.x, r.y, r.w, r.h, 22 * U); ctx.fillStyle = C.card; ctx.fill(); ctx.strokeStyle = C.edge; ctx.lineWidth = 2 * U; ctx.stroke(); ctx.restore(); }

  function drawWave(d, a, u, r) {
    card(a, r);
    ctx.save(); ctx.globalAlpha = a;
    const m = 34 * U, foot = 44 * U, rows = d.signals, row = Math.min(84 * U, (r.h - 2 * m - foot) / rows.length);
    const size = Math.min(26 * U, row * 0.42);
    ctx.font = '600 ' + size + 'px ' + MONO;
    const names = Math.min(r.w * 0.3, Math.max(...rows.map((s) => ctx.measureText(s.name).width)) + 26 * U);
    const x0 = r.x + m + names, x1 = r.x + r.w - m, top = r.y + (r.h - foot - row * rows.length) / 2, px = (t) => x0 + ((t - d.from) / (d.to - d.from)) * (x1 - x0);
    const now = d.from + (d.to - d.from) * ease(clamp((u - 0.12) / 0.68, 0, 1));
    ctx.textBaseline = 'middle';
    ctx.strokeStyle = C.edge; ctx.lineWidth = 1 * U;
    for (const v of ticks(d.from, d.to, 6)) {
      ctx.beginPath(); ctx.moveTo(px(v), top); ctx.lineTo(px(v), top + row * rows.length); ctx.stroke();
      ctx.fillStyle = C.faint; ctx.textAlign = 'center'; ctx.font = '500 ' + 20 * U + 'px ' + FONT; ctx.fillText(nice(v * d.tick, 's'), px(v), top + row * rows.length + 26 * U);
    }
    rows.forEach((s, i) => {
      const hi = top + i * row + row * 0.2, lo = top + i * row + row * 0.8, mid = (hi + lo) / 2;
      ctx.fillStyle = C.ink; ctx.textAlign = 'left'; ctx.font = '600 ' + fitted(s.name, size, 600, MONO, names - 16 * U) + 'px ' + MONO; ctx.fillText(s.name, r.x + m, mid);
      ctx.save(); ctx.beginPath(); ctx.rect(x0 - 2, top, px(now) - x0 + 2, row * rows.length); ctx.clip();
      const tone = s.bits > 1 ? C.memory : i === 0 ? C.faint : C.compute;
      const steps = s.at;
      if (s.bits === 1) {
        ctx.strokeStyle = tone; ctx.lineWidth = 3 * U; ctx.lineJoin = 'round'; ctx.beginPath();
        let started = false;
        steps.forEach(([t, v], n) => {
          const A = px(Math.max(t, d.from)), B = px(n + 1 < steps.length ? steps[n + 1][0] : d.to), y = v === '1' ? hi : v === '0' ? lo : mid;
          if (started) ctx.lineTo(A, y); else { ctx.moveTo(A, y); started = true; }
          ctx.lineTo(B, y);
        });
        ctx.stroke();
      } else {
        steps.forEach(([t, v], n) => {
          const A = px(Math.max(t, d.from)), B = px(n + 1 < steps.length ? steps[n + 1][0] : d.to), c = Math.min(7 * U, (B - A) / 2);
          if (B - A < 1) return;
          poly([[A, mid], [A + c, hi], [B - c, hi], [B, mid], [B - c, lo], [A + c, lo]]);
          ctx.fillStyle = alpha(C.memory, 0.16); ctx.fill(); ctx.strokeStyle = tone; ctx.lineWidth = 2 * U; ctx.stroke();
          ctx.font = '600 ' + size * 0.85 + 'px ' + MONO;
          if (ctx.measureText(v).width < B - A - 12 * U) { ctx.fillStyle = C.ink; ctx.textAlign = 'center'; ctx.fillText(v, (A + B) / 2, mid); }
        });
      }
      ctx.restore();
    });
    if (now < d.to) { ctx.strokeStyle = C.control; ctx.lineWidth = 2 * U; ctx.beginPath(); ctx.moveTo(px(now), top - 6 * U); ctx.lineTo(px(now), top + row * rows.length); ctx.stroke(); }
    ctx.restore();
  }

  function drawPlot(d, a, u, r) {
    card(a, r);
    ctx.save(); ctx.globalAlpha = a;
    const f = 21 * U, x0 = r.x + 130 * U, x1 = r.x + r.w - 50 * U, y0 = r.y + 74 * U, y1 = r.y + r.h - 66 * U;
    const X = d.log ? d.x.map(Math.log10) : d.x, xa = X[0], xb = X[X.length - 1];
    let lo = Math.min(...d.series.map((s) => Math.min(...s.y))), hi = Math.max(...d.series.map((s) => Math.max(...s.y)));
    const pad = (hi - lo) * 0.1 || Math.abs(hi) * 0.1 || 1; lo -= pad; hi += pad;
    const px = (v) => x0 + ((v - xa) / (xb - xa)) * (x1 - x0), py = (v) => y1 - ((v - lo) / (hi - lo)) * (y1 - y0);
    ctx.font = '500 ' + f + 'px ' + FONT; ctx.textBaseline = 'middle'; ctx.lineWidth = 1 * U; ctx.strokeStyle = C.edge;
    ticks(lo, hi, 5).forEach((v) => { ctx.beginPath(); ctx.moveTo(x0, py(v)); ctx.lineTo(x1, py(v)); ctx.stroke(); ctx.fillStyle = C.soft; ctx.textAlign = 'right'; ctx.fillText(nice(v, d.unit), x0 - 14 * U, py(v)); });
    (d.log ? Array.from({ length: Math.floor(xb) - Math.ceil(xa) + 1 }, (_, i) => Math.ceil(xa) + i) : ticks(xa, xb, 7)).forEach((v) => { ctx.beginPath(); ctx.moveTo(px(v), y0); ctx.lineTo(px(v), y1); ctx.stroke(); ctx.fillStyle = C.soft; ctx.textAlign = 'center'; ctx.fillText(nice(d.log ? Math.pow(10, v) : v, d.xunit), px(v), y1 + 28 * U); });
    const till = mix(xa, xb, ease(clamp((u - 0.12) / 0.65, 0, 1))), tones = [C.compute, C.memory, C.control, C.power];
    let lx = x1;
    d.series.slice().reverse().forEach((s, n) => {
      const j = d.series.length - 1 - n;
      ctx.font = '600 ' + f + 'px ' + MONO; ctx.textAlign = 'right'; ctx.fillStyle = C.ink; ctx.fillText(s.name, lx, r.y + 38 * U);
      const w = ctx.measureText(s.name).width; ctx.strokeStyle = tones[j % 4]; ctx.lineWidth = 5 * U; ctx.beginPath(); ctx.moveTo(lx - w - 44 * U, r.y + 38 * U); ctx.lineTo(lx - w - 12 * U, r.y + 38 * U); ctx.stroke(); lx -= w + 72 * U;
    });
    ctx.save(); ctx.beginPath(); ctx.rect(x0, y0, px(till) - x0, y1 - y0); ctx.clip(); ctx.lineJoin = 'round';
    d.series.forEach((s, j) => { ctx.strokeStyle = tones[j % 4]; ctx.lineWidth = 4 * U; ctx.beginPath(); s.y.forEach((v, i) => (i ? ctx.lineTo(px(X[i]), py(v)) : ctx.moveTo(px(X[i]), py(v)))); ctx.stroke(); });
    ctx.restore(); ctx.restore();
  }

  function mark(x, y, s, ok) {
    ctx.save(); ctx.lineWidth = s * 0.17; ctx.lineCap = 'round'; ctx.lineJoin = 'round'; ctx.strokeStyle = ok ? C.good : C.bad; ctx.beginPath();
    if (ok) { ctx.moveTo(x - s * 0.42, y + s * 0.02); ctx.lineTo(x - s * 0.1, y + s * 0.34); ctx.lineTo(x + s * 0.46, y - s * 0.36); } else { ctx.moveTo(x - s * 0.34, y - s * 0.34); ctx.lineTo(x + s * 0.34, y + s * 0.34); ctx.moveTo(x + s * 0.34, y - s * 0.34); ctx.lineTo(x - s * 0.34, y + s * 0.34); }
    ctx.stroke(); ctx.restore();
  }
  function drawResult(d, a, u, r) {
    const n = d.length, gap = 18 * U, h = Math.min(130 * U, (r.h - gap * (n - 1)) / n), top = r.y + (r.h - n * h - (n - 1) * gap) / 2, w = Math.min(r.w, 1300 * U), x = r.x + (r.w - w) / 2;
    d.forEach((q, i) => {
      const k = out((u - 0.08 - i * 0.1) / 0.14) * a, y = top + i * (h + gap) + (1 - k) * 24 * U;
      if (k <= 0) return;
      card(k, { x, y, w, h });
      ctx.save(); ctx.globalAlpha = k; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
      const lead = 96 * U;
      if (q.ok === true || q.ok === false) mark(x + lead * 0.55, y + h / 2, 40 * U, q.ok);
      const side = w * 0.4;
      ctx.fillStyle = q.ok === false ? C.bad : C.ink; ctx.font = '700 ' + fitted(q.value, 46 * U, 700, FONT, side - 20 * U) + 'px ' + FONT; ctx.fillText(q.value, x + lead, y + h / 2);
      const tx = x + lead + side, tw = w - lead - side - 30 * U;
      ctx.fillStyle = C.ink; ctx.font = '500 ' + fitted(q.text, 30 * U, 500, FONT, tw) + 'px ' + FONT; ctx.fillText(q.text, tx, y + h * (q.tool ? 0.37 : 0.5));
      if (q.tool) { ctx.fillStyle = C.soft; ctx.font = '500 ' + fitted(q.tool, 23 * U, 500, FONT, tw) + 'px ' + FONT; ctx.fillText(q.tool, tx, y + h * 0.68); }
      ctx.restore();
    });
  }

  // ------------------------------------------------------------------------------------------------- words around it
  function wrap(text, width) {
    const rows = ['']; 
    for (const w of text.split(' ')) { const next = rows[rows.length - 1] ? rows[rows.length - 1] + ' ' + w : w; if (ctx.measureText(next).width > width && rows[rows.length - 1]) rows.push(w); else rows[rows.length - 1] = next; }
    return rows;
  }
  function badge(basis, x, y, right, a) {
    const text = film.words[basis] || '', f = 25 * U;
    ctx.save(); ctx.globalAlpha = a; ctx.font = '600 ' + f + 'px ' + FONT; ctx.textBaseline = 'middle'; ctx.textAlign = 'left';
    const w = ctx.measureText(text).width + f * 2.9, h = f * 1.95, tone = basis === 'verified' ? C.good : basis === 'design' ? C.memory : C.soft, l = right ? x - w : x;
    round(ctx, l, y, w, h, h / 2); ctx.fillStyle = blend(C.bg, tone, 0.12); ctx.fill(); ctx.strokeStyle = tone; ctx.lineWidth = 2 * U; if (basis === 'concept') ctx.setLineDash([7 * U, 6 * U]); ctx.stroke(); ctx.setLineDash([]);
    const cx = l + f * 1.15, cy = y + h / 2;
    if (basis === 'verified') mark(cx, cy, f * 0.85, true);
    else if (basis === 'design') { ctx.strokeRect(cx - f * 0.33, cy - f * 0.33, f * 0.66, f * 0.66); ctx.beginPath(); for (const o of [-0.14, 0.14]) { ctx.moveTo(cx + o * f, cy - f * 0.33); ctx.lineTo(cx + o * f, cy - f * 0.55); ctx.moveTo(cx + o * f, cy + f * 0.33); ctx.lineTo(cx + o * f, cy + f * 0.55); } ctx.stroke(); }
    else { ctx.beginPath(); ctx.moveTo(cx - f * 0.4, cy + f * 0.38); ctx.lineTo(cx + f * 0.18, cy - f * 0.36); ctx.lineTo(cx + f * 0.4, cy - f * 0.12); ctx.lineTo(cx - f * 0.18, cy + f * 0.42); ctx.closePath(); ctx.stroke(); }
    ctx.fillStyle = C.ink; ctx.fillText(text, l + f * 1.95, cy + f * 0.04); ctx.restore();
    return h;
  }
  function around(t, i) {
    const s = scenes[i], u = t - starts[i], a = ease(u / 0.45) * (i < scenes.length - 1 ? ease((s.seconds - u) / 0.25) : 1), m = 84 * U, tall = H > W * 1.1;
    // The words stand on a calm ground, whatever passes behind them.
    const from = tall ? 270 * U : 190 * U, to = H - (tall ? 330 : W < H * 1.4 ? 250 : 200) * U;
    for (const [y0, y1] of [[0, from], [H, to]]) {
      const g = ctx.createLinearGradient(0, y0, 0, y1); g.addColorStop(0, C.bg); g.addColorStop(0.72, alpha(C.bg, 0.92)); g.addColorStop(1, alpha(C.bg, 0));
      ctx.fillStyle = g; ctx.fillRect(0, Math.min(y0, y1), W, Math.abs(y1 - y0));
    }
    ctx.save(); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.globalAlpha = 1; ctx.fillStyle = C.soft; ctx.font = '600 ' + 26 * U + 'px ' + FONT; ctx.fillText(film.title, m, 92 * U);
    badge(s.basis, tall ? m : W - m, tall ? 200 * U : 56 * U, !tall, 1);
    ctx.globalAlpha = a; ctx.fillStyle = C.ink; const size = fitted(s.title, 60 * U, 700, FONT, W - 2 * m - (tall ? 0 : 380 * U)); ctx.font = '700 ' + size + 'px ' + FONT; ctx.fillText(s.title, m, 160 * U);
    ctx.fillStyle = C.ink;
    // The whole sentence is always there: smaller letters before lost words.
    let rows, f = 38 * U;
    for (const most = tall ? 4 : W < H * 1.4 ? 3 : 2; ; f *= 0.94) { ctx.font = '500 ' + f + 'px ' + FONT; rows = wrap(s.say, Math.min(W - 2 * m, 1500 * U)); if (rows.length <= most || f < 24 * U) break; }
    rows.forEach((r, n) => ctx.fillText(r, m, H - 92 * U - (rows.length - 1 - n) * f * 1.32));
    ctx.globalAlpha = 1;
    const gap = 12 * U, w = (W - 2 * m - gap * (scenes.length - 1)) / scenes.length;
    scenes.forEach((_, n) => { const x = m + n * (w + gap), y = H - 48 * U; round(ctx, x, y, w, 7 * U, 4 * U); ctx.fillStyle = C.edge; ctx.fill(); const k = clamp((t - starts[n]) / scenes[n].seconds, 0, 1); if (k > 0) { round(ctx, x, y, Math.max(7 * U, w * k), 7 * U, 4 * U); ctx.fillStyle = C.compute; ctx.fill(); } });
    ctx.restore();
  }

  function draw(t) {
    t = clamp(t, 0, total - 1e-4);
    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    const g = ctx.createRadialGradient(W * 0.5, H * 0.42, 0, W * 0.5, H * 0.42, Math.max(W, H) * 0.75);
    g.addColorStop(0, C.bg2); g.addColorStop(1, C.bg); ctx.fillStyle = g; ctx.fillRect(0, 0, W, H);
    const i = sceneAt(t), s = scenes[i], u = t - starts[i], tall = H > W * 1.1;
    area = video ? { x: 84 * U, y: (tall ? 290 : 205) * U, w: W - 168 * U, h: H - (tall ? 620 : W < H * 1.4 ? 450 : 400) * U } : { x: 10, y: 10, w: W - 20, h: H - 20 };
    // How much each part matters now, fading from the last scene's focus.
    const m = i ? ease(u / 0.7) : 1, now = focusOf(s), then = i ? focusOf(scenes[i - 1]) : now;
    const weight = (f, id) => (!f || f.includes(id) ? 1 : 0);
    const on = (id) => mix(weight(then, id), weight(now, id), m);
    const chart = (x) => (x && !DRAWN(x) ? 1 : 0), board = 1 - mix(chart(scenes[i - 1]), chart(s), ease(u / 0.55));
    if (board > 0.01 && parts.length) {
      const cam = cameraAt(t);
      ctx.save(); ctx.globalAlpha = 1;
      const seen = parts.filter((p) => appear[p.id] !== undefined && appear[p.id] <= t);
      const depth = (p) => (p.x + p.w / 2) * cam.sa + (p.y + p.d / 2) * cam.ca;
      parts.filter((p) => p.plate).forEach((p) => { const k = ease((t - (appear[p.id] ?? 0) + 0.2) / 0.6); if (k > 0) drawPlate(cam, p, k); });
      links.forEach((l) => drawLink(cam, l, t, Math.min(on(l.from), on(l.to)), i));
      const tags = drawFlows(cam, t, i);
      seen.filter((p) => !p.plate).sort((a, b) => a.z - b.z || depth(a) - depth(b)).forEach((p) => drawPart(cam, p, t, on(p.id)));
      drawWidths(cam, t, s, on);
      drawTags(cam, tags);
      ctx.restore();
      if (board < 0.99) { ctx.save(); ctx.globalAlpha = 1 - board; ctx.fillStyle = C.bg; ctx.fillRect(0, 0, W, H); ctx.restore(); }
    }
    const show = (x, a, v) => { if (!x || a <= 0.01) return; if (x.wave) drawWave(x.wave, a, v, area); else if (x.plot) drawPlot(x.plot, a, v, area); else if (x.result) drawResult(x.result, a, v, area); };
    if (i && u < 0.4) show(scenes[i - 1], 1 - ease(u / 0.35), 1);
    show(s, ease((u - 0.15) / 0.5), u / s.seconds);
    if (video) around(t, i);
  }

  function resize() {
    if (video) { W = film.width; H = film.height; U = Math.min(W, H) / 1080; canvas.width = W; canvas.height = H; return; }
    const r = canvas.getBoundingClientRect(), q = Math.min(2, window.devicePixelRatio || 1);
    W = Math.max(200, r.width); H = Math.max(150, r.height); U = clamp(Math.min(W, H) / 900, 0.55, 1);
    canvas.width = Math.round(W * q); canvas.height = Math.round(H * q);
  }

  const ready = (document.fonts && document.fonts.load ? Promise.all(['500', '600', '650', '700'].map((w) => document.fonts.load(w + " 20px 'Inter Tight'")).concat(document.fonts.load("600 20px 'IBM Plex Mono'"))) : Promise.resolve()).catch(() => {});
  resize();
  window.aroFilm = { seconds: total, starts, draw: (t) => draw(t + (film.from || 0)), ready };

  if (video) {
    // HyperFrames asks for each frame by its time.
    const length = film.length || total;
    let at = 0;
    const line = { seek: (t) => { at = Number(t) || 0; window.aroFilm.draw(at); return line; }, totalTime: (t) => (t === undefined ? at : line.seek(t)), time: (t) => (t === undefined ? at : line.seek(t)), duration: () => length, totalDuration: () => length, pause: (t) => { if (t !== undefined) line.seek(t); return line; }, play: () => line, paused: () => true, timeScale: () => 1, getChildren: () => [], kill: () => {} };
    window.__timelines = window.__timelines || {};
    window.__timelines.root = line;
    window.aroFilm.draw(0);
    ready.then(() => window.aroFilm.draw(at));
    return;
  }

  // ---------------------------------------------------------------------------------------------------- on a screen
  const $ = (id) => document.getElementById(id);
  let time = 0, playing = false, last = 0, told = -1;
  const send = (m) => { try { if (window.AroFilm) window.AroFilm.postMessage(JSON.stringify(m)); else if (window.parent !== window) window.parent.postMessage(Object.assign({ aro: 'film' }, m), '*'); } catch (_) { /* nobody listens */ } };
  const bar = $('bar');
  scenes.forEach((s, i) => {
    const b = document.createElement('button');
    b.type = 'button'; b.style.flexGrow = String(s.seconds); b.setAttribute('aria-label', (i + 1) + '. ' + s.title); b.innerHTML = '<i><u></u></i>';
    b.onclick = () => { seek(starts[i] + 0.001); play(true); };
    bar.appendChild(b);
  });
  function paint() {
    draw(time);
    const i = sceneAt(Math.min(time, total - 1e-3)), s = scenes[i];
    if (i !== told) {
      told = i;
      $('title').textContent = s.title; $('say').textContent = s.say; $('step').textContent = (i + 1) + ' / ' + scenes.length;
      $('basis').textContent = film.words[s.basis] || ''; $('basis').className = s.basis;
      send({ scene: i });
    }
    bar.querySelectorAll('u').forEach((x, n) => { x.style.width = clamp((time - starts[n]) / scenes[n].seconds, 0, 1) * 100 + '%'; });
    bar.querySelectorAll('button').forEach((x, n) => { if (n === i) x.setAttribute('aria-current', 'step'); else x.removeAttribute('aria-current'); });
  }
  function tick(now) {
    if (!playing) return;
    time += Math.min(0.1, (now - last) / 1000); last = now;
    if (time >= total) { time = total - 1e-3; play(false); send({ ended: true }); }
    paint();
    if (playing) requestAnimationFrame(tick);
  }
  function play(on) {
    if (on && time >= total - 0.01) time = 0;
    playing = on; $('play').className = on ? 'on' : ''; $('play').setAttribute('aria-label', on ? film.words.pause : film.words.play);
    if (on) { last = performance.now(); requestAnimationFrame(tick); }
    send({ playing: on });
  }
  function seek(t) { time = clamp(t, 0, total - 1e-3); paint(); }
  $('play').onclick = () => play(!playing);
  window.addEventListener('message', (e) => { const m = e.data; if (m && m.aro === 'film-do') { if (typeof m.scene === 'number' && scenes[m.scene]) { seek(starts[m.scene] + 0.001); play(true); } if (m.pause) play(false); } });
  window.aroDo = (m) => { if (typeof m.scene === 'number' && scenes[m.scene]) { seek(starts[m.scene] + 0.001); play(true); } if (m.pause) play(false); };
  document.addEventListener('keydown', (e) => { if (e.key === ' ' && e.target === document.body) { e.preventDefault(); play(!playing); } if (e.key === 'ArrowRight') seek(time + 1); if (e.key === 'ArrowLeft') seek(time - 1); });
  // Dragging turns the model, tapping plays.
  let hold = null;
  canvas.addEventListener('pointerdown', (e) => { hold = { x: e.clientX, y: e.clientY, yaw: orbit.yaw, pitch: orbit.pitch, moved: false }; canvas.setPointerCapture(e.pointerId); });
  canvas.addEventListener('pointermove', (e) => { if (!hold) return; const dx = e.clientX - hold.x, dy = e.clientY - hold.y; if (Math.hypot(dx, dy) > 6) hold.moved = true; if (hold.moved) { orbit.yaw = clamp(hold.yaw + dx * 0.006, -1.1, 1.1); orbit.pitch = clamp(hold.pitch + dy * 0.004, -0.45, 0.6); if (!playing) paint(); } });
  canvas.addEventListener('pointerup', () => { if (hold && !hold.moved) play(!playing); hold = null; });
  canvas.addEventListener('pointercancel', () => { hold = null; });
  canvas.addEventListener('dblclick', () => { orbit.yaw = orbit.pitch = 0; paint(); });
  new ResizeObserver(() => { resize(); paint(); }).observe(canvas);
  document.addEventListener('visibilitychange', () => { if (document.hidden) play(false); });
  ready.then(paint);
  paint();
  if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches && film.autoplay !== false) play(true);
})();
