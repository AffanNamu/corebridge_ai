// ARO's design visualization player (docs/DESIGN_VISUALIZATION.md). It draws one compiled explanation (scene.ts) as a pure
// function of time: the same second always gives the same picture. So the website, the app and the MP4 renderer all run this
// one file, playing costs nothing, and a changed scene leaves every other frame as it was.
// The solid bodies, their light and the lens are in stage.js; without WebGL 2 this file draws them flat.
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
  // A look of the user's own (look.ts): the colours are worked out there, so that words stay readable.
  C.rim = C.edge; C.on = C.compute;
  Object.assign(C, film.paint || {});
  const look = Object.assign({ pattern: 'glow', finish: 'blocks' }, film.style), real = look.finish === 'real', BIG = look.big ? 1.2 : 1;
  const parts = film.parts, links = film.links, scenes = film.scenes;
  // A line drawing stays a drawing. Everything else gets a stage, where the device can.
  let stage = null;
  try { if (look.finish !== 'lines' && parts.length && film.stage !== 'flat' && typeof aroStage === 'function') stage = aroStage(film, look); } catch (_) { stage = null; }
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
  const blend = (a, b, k) => { const x = rgb(a), y = rgb(b); return '#' + x.map((v, i) => Math.round(mix(v, y[i], k)).toString(16).padStart(2, '0')).join(''); };
  const lum = (h) => { const c = rgb(h).map((v) => { v /= 255; return v <= 0.04045 ? v / 12.92 : Math.pow((v + 0.055) / 1.055, 2.4); }); return 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2]; };
  /** Words on a colour: dark or light, whichever reads better. */
  const inkOn = (h) => (lum(h) > 0.18 ? '#0B0F0C' : '#FFFFFF');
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
  /** 0 to 3: how much the picture had to be made lighter for this device. */
  let slow = 0, late = 0, frames = 0;
  let area = { x: 0, y: 0, w: W, h: H };
  const orbit = { yaw: 0, pitch: 0 };
  const VIEWS = { plan: [0, Math.PI / 2], depth: [-0.2, 0.86] };
  const project = (cam, x, y, z) => {
    const s = x * cam.sa + y * cam.ca, X = x * cam.ca - y * cam.sa, Y = s * cam.se - z * cam.ce;
    // The stage has a lens: what is nearer is larger.
    const k = cam.D ? cam.k * cam.D / Math.max(cam.D * 0.1, cam.D - (s * cam.ce + z * cam.se - cam.n)) : cam.k;
    return [area.x + area.w / 2 + (X - cam.x) * k, area.y + area.h / 2 + (Y - cam.y) * k];
  };
  const angles = (yaw, pitch) => ({ ca: Math.cos(yaw), sa: Math.sin(yaw), se: Math.sin(pitch), ce: Math.cos(pitch) });
  /** How far away the lens stands, and the plane that is as large as it is drawn. */
  const LENS = 1.75;
  const lens = (cam) => { if (stage) { cam.D = LENS * Math.max(W, H) / cam.k; cam.n = cam.y / cam.se * cam.ce; } return cam; };

  function frameFor(i, yaw, pitch) {
    // A scene that shows a chart keeps the camera where it was.
    while (i > 0 && !DRAWN(scenes[i])) i--;
    const s = scenes[i];
    const seen = parts.filter((p) => appear[p.id] !== undefined && appear[p.id] < starts[i] + s.seconds);
    let on = s.focus && s.focus.length && s.zoom !== false ? s.focus.map((id) => byId[id]).filter(Boolean) : seen;
    if (!on.length) on = seen.length ? seen : parts;
    const c = angles(yaw, pitch);
    let a = Infinity, b = Infinity, d = -Infinity, e = -Infinity;
    const all = [];
    const add = (x, y, z) => {
      const X = x * c.ca - y * c.sa, Y = (x * c.sa + y * c.ca) * c.se - z * c.ce;
      a = Math.min(a, X); d = Math.max(d, X); b = Math.min(b, Y); e = Math.max(e, Y); if (stage) all.push([x, y, z]);
    };
    on.forEach((p) => { for (const x of [p.x, p.x + p.w]) for (const y of [p.y, p.y + p.d]) { add(x, y, p.z); add(x, y, p.z + p.h); } });
    const ids = {}; on.forEach((p) => { ids[p.id] = 1; });
    links.forEach((l) => { if (ids[l.from] && ids[l.to]) l.path.forEach((q) => add(q[0], q[1], film.floor)); });
    // The whole picture has its ground in view as well.
    if (on.length === parts.filter((p) => !p.plate).length) parts.filter((p) => p.plate).forEach((p) => { for (const x of [p.x, p.x + p.w]) for (const y of [p.y, p.y + p.d]) add(x, y, p.z); });
    const pad = on === seen ? 0.35 : 0.9;
    const k = Math.min(area.w / (d - a + 2 * pad), area.h / (e - b + 2 * pad), 150 * U);
    const cam = { x: (a + d) / 2, y: (b + e) / 2, k };
    // Through a lens the near side is larger: move and step back until all of it is in the picture.
    for (let n = 0; stage && n < 5; n++) {
      const q = lens(Object.assign({}, c, cam)); let l = Infinity, r = -Infinity, u = Infinity, v = -Infinity;
      all.forEach((o) => { const m = project(q, o[0], o[1], o[2]); l = Math.min(l, m[0]); r = Math.max(r, m[0]); u = Math.min(u, m[1]); v = Math.max(v, m[1]); });
      const g = 2 * pad * cam.k, f = Math.min((area.w - g) / (r - l), (area.h - g) / (v - u), 150 * U / cam.k);
      cam.x += ((l + r) / 2 - area.x - area.w / 2) / cam.k; cam.y += ((u + v) / 2 - area.y - area.h / 2) / cam.k; cam.k *= clamp(f, 0.5, 1.6);
    }
    return cam;
  }

  const glide = (x) => { x = clamp(x, 0, 1); return x * x * x * (x * (6 * x - 15) + 10); };
  /** Each scene is seen from a little further round, and the camera never stands quite still. */
  const side = (i) => [0, 0.13, -0.09, 0.07, -0.13, 0.1, -0.05][i % 7];
  function cameraAt(t) {
    const i = sceneAt(t);
    const seen = (n) => { while (n > 0 && !DRAWN(scenes[n])) n--; return n; };
    const view = (n) => VIEWS[scenes[seen(n)].view] || VIEWS.depth;
    const now = view(i), then = view(Math.max(0, i - 1));
    const m = i === 0 ? 1 : (stage ? glide : ease)((t - starts[i]) / Math.min(stage ? 1.5 : 1.1, scenes[i].seconds * (stage ? 0.5 : 0.45)));
    let drift = Math.sin((t / Math.max(total, 1)) * Math.PI * 2) * 0.035, dip = 0, back = 1;
    const lean = Math.cos(mix(then[1], now[1], m)), whole = t / Math.max(total, 1);
    if (stage) {
      drift = mix(side(seen(Math.max(0, i - 1))), side(seen(i)), m) + Math.sin(whole * Math.PI * 1.7 - 0.6) * 0.075;
      // The film opens low and wide, and settles; then it moves in, hardly to be seen.
      const open = Math.pow(1 - clamp(t / Math.min(2.6, scenes[0].seconds * 0.8), 0, 1), 3);
      if (now[1] < 1.5) { dip = -0.2 * open; drift += 0.3 * open; }
      back = (1 - 0.14 * open) * (0.975 + 0.025 * ease((t - starts[i]) / scenes[i].seconds) * m + (i ? 0.025 * (1 - m) : 0));
    }
    const yaw = mix(then[0], now[0], m) + (drift + orbit.yaw) * (lean > 0.05 ? 1 : 0), pitch = clamp(mix(then[1], now[1], m) + dip * (lean > 0.05 ? 1 : 0) + orbit.pitch, 0.35, Math.PI / 2);
    const A = frameFor(Math.max(0, i - 1), yaw, pitch), B = frameFor(i, yaw, pitch);
    // Between two places it steps back a little, so the viewer keeps the overview.
    const far = Math.hypot(A.x - B.x, A.y - B.y) * Math.min(A.k, B.k) / Math.max(area.w, 1);
    const k = back * Math.exp(mix(Math.log(A.k), Math.log(B.k), m)) * (1 - Math.min(0.18, far * 0.3) * Math.sin(Math.PI * m));
    return lens(Object.assign(angles(yaw, pitch), { x: mix(A.x, B.x, m), y: mix(A.y, B.y, m), k, lean }));
  }

  // --------------------------------------------------------------------------------------------------------- drawing
  function flat(cam, x, y, z, cx, cy) { // draw on the plane at height z: the unit is one grid step; exact around (cx, cy)
    if (cam.D) {
      const e = 0.05, X = x + (cx || 0), Y = y + (cy || 0), o = project(cam, X, Y, z), p = project(cam, X + e, Y, z), q = project(cam, X, Y + e, z);
      const a = (p[0] - o[0]) / e, b = (p[1] - o[1]) / e, c = (q[0] - o[0]) / e, d = (q[1] - o[1]) / e;
      ctx.transform(a, b, c, d, o[0] - a * (cx || 0) - c * (cy || 0), o[1] - b * (cx || 0) - d * (cy || 0));
      return;
    }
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

  function drawPlate(cam, p, a, t) {
    const r = 0.35;
    box(cam, Object.assign({}, p, { r }), a, C.plate, C.plate2, 1, C.rim);
    ctx.save();
    flat(cam, p.x, p.y, p.z + p.h);
    ctx.globalAlpha = a * 0.8;
    ctx.fillStyle = C.dot;
    const n = 1;
    if (real) {
      // A circuit board: a hole with a gold ring in each corner.
      for (const [x, y] of [[0.5, 0.5], [p.w - 0.5, 0.5], [0.5, p.d - 0.5], [p.w - 0.5, p.d - 0.5]]) {
        ctx.globalAlpha = a; ctx.fillStyle = '#C99A3C'; ctx.beginPath(); ctx.arc(x, y, 0.27, 0, 7); ctx.fill();
        ctx.fillStyle = C.bg; ctx.beginPath(); ctx.arc(x, y, 0.16, 0, 7); ctx.fill();
      }
      ctx.globalAlpha = a * 0.55; ctx.strokeStyle = '#FFFFFF'; ctx.lineWidth = 0.025;
      parts.forEach((q) => { const k = q.plate ? 0 : ease((t - appear[q.id]) / 0.5); if (k > 0) { ctx.globalAlpha = a * 0.55 * k; ctx.strokeRect(q.x - p.x - 0.13, q.y - p.y - 0.13, q.w + 0.26, q.d + 0.26); } });
    } else for (let x = n / 2; x < p.w; x += n) for (let y = n / 2; y < p.d; y += n) { ctx.beginPath(); ctx.arc(x, y, 0.028, 0, 7); ctx.fill(); }
    if (p.label) {
      ctx.globalAlpha = a * 0.9; ctx.fillStyle = C.faint; ctx.textBaseline = 'alphabetic'; ctx.textAlign = 'left';
      ctx.scale(0.01, 0.01);
      ctx.font = '600 26px ' + FONT;
      ctx.fillText(p.label, 34, p.d * 100 - 20);
    }
    ctx.restore();
  }

  function box(cam, p, a, top, side, bright, edge, lift) {
    prism(cam, outline(p.w, p.d, Math.min(p.r || 0.16, p.w / 2, p.d / 2)).map((q) => [q[0] + p.x, q[1] + p.y]), p.z + (lift || 0), p.h, a, top, side, bright, edge);
  }

  /** A solid body: an outline on the ground (clockwise), drawn up to a height. */
  function prism(cam, pts, z, high, a, top, side, bright, edge) {
    const thin = !edge ? 0 : Math.max(1, 0.03 * cam.k * bright), see = look.finish === 'glass' ? 0.3 : look.finish === 'lines' ? 0.12 : 1;
    ctx.save();
    ctx.globalAlpha = a * see;
    if (cam.lean > 0.04) {
      const up = pts.map((q) => project(cam, q[0], q[1], z + high)), low = pts.map((q) => project(cam, q[0], q[1], z));
      for (let i = 0; i < pts.length; i++) {
        const j = (i + 1) % pts.length;
        const nx = pts[j][1] - pts[i][1], ny = pts[i][0] - pts[j][0], l = Math.hypot(nx, ny) || 1;
        if ((nx * cam.sa + ny * cam.ca) / l <= -0.02) continue;
        const shade = clamp(0.35 + 0.55 * ((nx * -0.35 + ny * 0.75) / l), 0, 1);
        const q = [up[i], up[j], low[j], low[i]];
        poly(q);
        ctx.fillStyle = blend(side, top, 0.08 + shade * 0.42);
        ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 0.8;
        ctx.fill(); if (see === 1) ctx.stroke();
      }
      if (see < 1 && thin) {
        // Seen through, or only drawn: the lower edge and the corners are there as well.
        ctx.globalAlpha = a * 0.55; ctx.strokeStyle = edge; ctx.lineWidth = thin * 0.7; ctx.lineJoin = 'round';
        poly(low); ctx.stroke();
        for (let i = 2; i < pts.length; i += Math.max(1, Math.round(pts.length / 4))) { ctx.beginPath(); ctx.moveTo(up[i][0], up[i][1]); ctx.lineTo(low[i][0], low[i][1]); ctx.stroke(); }
        ctx.globalAlpha = a * see;
      }
    }
    poly(pts.map((q) => project(cam, q[0], q[1], z + high)));
    ctx.fillStyle = top; ctx.fill();
    ctx.globalAlpha = a;
    if (thin) {
      ctx.strokeStyle = edge; ctx.lineWidth = thin; ctx.lineJoin = 'round';
      if (look.finish === 'neon') { ctx.shadowColor = edge; ctx.shadowBlur = 0.22 * cam.k * bright * (canvas.width / W); }
      ctx.stroke();
    }
    ctx.restore();
  }
  const circle = (x, y, r, n) => Array.from({ length: n || 28 }, (_, i) => { const q = (i / (n || 28)) * Math.PI * 2; return [x + r * Math.cos(q), y + r * Math.sin(q)]; });

  // What the bodies are made of, when nobody asked for another colour.
  const MADE = { chip: '#1C1F23', round: '#AEB6BD', gear: '#A7AFB6', passive: '#2C2F33', diode: '#222529', connector: '#2A62A8', coil: '#2B2E32', battery: '#2F3A46', panel: '#12305E', screen: '#1D2A33', module: '#B4BABF' };
  const METAL = '#C9CFD4';

  /**
   * A part drawn as the thing it is. `draw(z)` puts it on the board; `face` is where its words go: x, y, width and depth from its
   * corner, and the height they lie at.
   */
  function shaped(cam, p, a, t, top, side, bright, edge, lift, tone) {
    const z = p.z + lift, x = p.x, y = p.y, w = p.w, d = p.d, h = p.h, b = Math.min(1.4, bright);
    const body = (X, Y, W1, D1, Z, H1, r, c, s, e) => box(cam, { x: X, y: Y, z: Z, w: W1, d: D1, h: H1, r }, a, c, s, b, e === undefined ? edge : e, 0);
    const quad = (pts, c) => { ctx.save(); ctx.globalAlpha = a; poly(pts.map((q) => project(cam, q[0], q[1], q[2]))); ctx.fillStyle = c; ctx.fill(); ctx.restore(); };
    const metal = look.finish === 'lines' ? edge : METAL;
    const leads = (deep) => body(x, y + d / 2 - deep / 2, w, deep, z, 0.07, 0.04, metal, blend(metal, '#000000', 0.4), null);
    if (p.shape === 'chip') {
      const n = Math.max(3, Math.round(w / 0.36)), m = Math.max(2, Math.round(d / 0.36)), dark = blend(metal, '#000000', 0.35), i = 0.24, thick = 0.08;
      for (let k = 0; k < n; k++) for (const s of [0, 1]) {
        const cx = x + ((k + 0.5) / n) * (w - 0.5) + 0.25, y0 = s ? y + d - i : y, y1 = s ? y + d : y + i;
        quad([[cx - thick, y0, z + 0.12], [cx + thick, y0, z + 0.12], [cx + thick, y1, z + (s ? 0.02 : 0.12)], [cx - thick, y1, z + (s ? 0.02 : 0.12)]], s ? metal : dark);
      }
      for (let k = 0; k < m; k++) for (const s of [0, 1]) {
        const cy = y + ((k + 0.5) / m) * (d - 0.5) + 0.25, x0 = s ? x + w - i : x, x1 = s ? x + w : x + i;
        quad([[x0, cy - thick, z + 0.08], [x1, cy - thick, z + 0.08], [x1, cy + thick, z + 0.08], [x0, cy + thick, z + 0.08]], blend(metal, '#000000', 0.12));
      }
      body(x + i, y + i, w - 2 * i, d - 2 * i, z + 0.05, h - 0.05, 0.07, top, side);
      // The dot beside pin 1.
      ctx.save(); flat(cam, x + i + 0.17, y + d - i - 0.17, z + h); ctx.globalAlpha = a * 0.9; ctx.fillStyle = tone; ctx.beginPath(); ctx.arc(0, 0, 0.065, 0, 7); ctx.fill(); ctx.restore();
      return [i + 0.04, i, w - 2 * i - 0.08, d - 2 * i, h];
    }
    if (p.shape === 'round' || p.shape === 'gear') {
      const r = Math.min(w, d) / 2, cx = x + w / 2, cy = y + d / 2;
      leads(0.3);
      if (p.shape === 'round') {
        prism(cam, circle(cx, cy, r), z + 0.04, h - 0.04, a, top, side, b, edge);
        ctx.save(); flat(cam, cx, cy, z + h); ctx.globalAlpha = a * 0.5; ctx.strokeStyle = blend(top, '#000000', 0.35); ctx.lineWidth = 0.04; ctx.beginPath(); ctx.arc(0, 0, r * 0.9, 0, 7); ctx.stroke(); ctx.restore();
        return [w / 2 - r * 0.84, d / 2 - r * 0.6, r * 1.68, r * 1.2, h];
      }
      // Its teeth turn; every second one the other way round.
      const n = 14, spin = t * 0.7 * (parts.indexOf(p) % 2 ? 1 : -1) + (parts.indexOf(p) % 2 ? Math.PI / n : 0), pts = [];
      for (let k = 0; k < n; k++) for (const [q, s] of [[-0.3, 0.84], [-0.17, 1], [0.17, 1], [0.3, 0.84]]) { const g = spin + ((k + q) / n) * Math.PI * 2; pts.push([cx + r * s * Math.cos(g), cy + r * s * Math.sin(g)]); }
      prism(cam, pts, z + 0.04, h - 0.04, a, top, side, b, edge);
      ctx.save(); flat(cam, cx, cy, z + h); ctx.globalAlpha = a; ctx.fillStyle = blend(top, '#FFFFFF', lum(top) > 0.18 ? 0.25 : 0.06); ctx.beginPath(); ctx.arc(0, 0, r * 0.76, 0, 7); ctx.fill(); ctx.restore();
      return [w / 2 - r * 0.72, d / 2 - r * 0.52, r * 1.44, r * 1.04, h];
    }
    if (p.shape === 'passive' || p.shape === 'diode') {
      const c = 0.42, dark = blend(metal, '#000000', 0.4), D = d * 0.8, Y = y + d * 0.1;
      if (p.shape === 'passive') { body(x, Y, c + 0.1, D, z, h, 0.06, metal, dark); body(x + w - c - 0.1, Y, c + 0.1, D, z, h, 0.06, metal, dark); body(x + c, Y + 0.02, w - 2 * c, D - 0.04, z, h + 0.01, 0.03, top, side); return [c + 0.05, d * 0.1, w - 2 * c - 0.1, D, h + 0.01]; }
      leads(0.7);
      body(x + 0.3, Y, w - 0.6, D, z + 0.03, h, 0.08, top, side);
      quad([[x + w - 0.72, Y + 0.02, z + h + 0.035], [x + w - 0.5, Y + 0.02, z + h + 0.035], [x + w - 0.5, Y + D - 0.02, z + h + 0.035], [x + w - 0.72, Y + D - 0.02, z + h + 0.035]], '#E8ECEF');
      return [0.36, d * 0.1, w - 1.12, D, h + 0.03];
    }
    if (p.shape === 'connector') {
      body(x, y, w, d, z, h, 0.06, top, side);
      const n = Math.max(2, Math.round(w / 0.8));
      ctx.save(); flat(cam, x, y, z + h); ctx.globalAlpha = a;
      for (let k = 0; k < n; k++) { const cx = ((k + 0.5) / n) * w; ctx.fillStyle = '#101418'; ctx.beginPath(); ctx.arc(cx, 0.42, 0.26, 0, 7); ctx.fill(); ctx.fillStyle = METAL; ctx.beginPath(); ctx.arc(cx, 0.42, 0.2, 0, 7); ctx.fill(); ctx.strokeStyle = '#5A6268'; ctx.lineWidth = 0.06; ctx.beginPath(); ctx.moveTo(cx - 0.13, 0.33); ctx.lineTo(cx + 0.13, 0.51); ctx.stroke(); }
      ctx.restore();
      return [0.12, 0.74, w - 0.24, d - 0.8, h];
    }
    if (p.shape === 'coil') {
      const wire = '#C67B3E', n = Math.round((w - 0.3) / 0.16);
      leads(0.5);
      body(x + 0.12, y + 0.05, w - 0.24, d - 0.1, z + 0.03, h, 0.3, wire, '#6E3E1B');
      ctx.save(); flat(cam, x, y, z + h + 0.03); ctx.globalAlpha = a * 0.7; ctx.strokeStyle = '#7A4520'; ctx.lineWidth = 0.035; ctx.beginPath();
      for (let k = 1; k < n; k++) { const X = 0.15 + ((w - 0.3) * k) / n, in1 = X < 0.42 || X > w - 0.42 ? 0.2 : 0.08; ctx.moveTo(X, in1); ctx.lineTo(X, d - in1); }
      ctx.stroke(); ctx.restore();
      const I = 0.36, J = 0.26;
      body(x + I, y + J, w - 2 * I, d - 2 * J, z + h + 0.03, 0.04, 0.12, top, side);
      return [I + 0.04, J, w - 2 * I - 0.08, d - 2 * J, h + 0.07];
    }
    if (p.shape === 'battery') {
      const end = 0.62;
      body(x + w - 0.1, y + d / 2 - 0.3, 0.1, 0.6, z + 0.1, h * 0.6, 0.03, METAL, '#7C858C');
      body(x, y, w - 0.08, d, z, h, 0.26, top, side);
      ctx.save(); flat(cam, x, y, z + h); ctx.globalAlpha = a;
      ctx.fillStyle = tone; ctx.beginPath(); ctx.roundRect(w - 0.08 - end, 0.03, end - 0.03, d - 0.06, [0, 0.24, 0.24, 0]); ctx.fill();
      ctx.fillStyle = inkOn(tone); ctx.fillRect(w - 0.08 - end / 2 - 0.18, d / 2 - 0.045, 0.36, 0.09); ctx.fillRect(w - 0.08 - end / 2 - 0.045, d / 2 - 0.18, 0.09, 0.36);
      ctx.restore();
      return [0.12, 0, w - end - 0.28, d, h];
    }
    if (p.shape === 'panel') {
      body(x, y, w, d, z, h, 0.05, METAL, '#6B747B');
      ctx.save(); flat(cam, x, y, z + h); ctx.globalAlpha = a; ctx.fillStyle = top; ctx.fillRect(0.08, 0.08, w - 0.16, d - 0.16);
      ctx.strokeStyle = blend(top, '#FFFFFF', 0.45); ctx.lineWidth = 0.02; ctx.beginPath();
      for (let k = 1; k < 8; k++) { const X = 0.08 + ((w - 0.16) * k) / 8; ctx.moveTo(X, 0.08); ctx.lineTo(X, d - 0.08); }
      for (let k = 1; k < 5; k++) { const Y = 0.08 + ((d - 0.16) * k) / 5; ctx.moveTo(0.08, Y); ctx.lineTo(w - 0.08, Y); }
      ctx.stroke(); ctx.globalAlpha = a * 0.86; ctx.fillStyle = top; ctx.fillRect(0.3, 0.32, w - 0.6, d - 0.64); ctx.restore();
      return [0.32, 0.32, w - 0.64, d - 0.64, h];
    }
    if (p.shape === 'screen') {
      body(x, y, w, d, z, h, 0.1, '#0C0F12', '#050607');
      ctx.save(); flat(cam, x, y, z + h); ctx.globalAlpha = a; const g = ctx.createLinearGradient(0, 0, w, d); g.addColorStop(0, blend(top, tone, 0.35)); g.addColorStop(1, top); ctx.fillStyle = g; ctx.beginPath(); ctx.roundRect(0.14, 0.14, w - 0.28, d - 0.28, 0.06); ctx.fill(); ctx.restore();
      return [0.18, 0.14, w - 0.36, d - 0.28, h];
    }
    // A module: a small board of its own, an aerial, and a metal lid.
    body(x, y, w, d, z, 0.12, 0.04, '#15181C', '#08090A', null);
    ctx.save(); flat(cam, x, y, z + 0.12); ctx.globalAlpha = a; ctx.strokeStyle = '#D0A247'; ctx.lineWidth = 0.06; ctx.beginPath(); ctx.moveTo(0.12, d - 0.2);
    for (let k = 0; k < 5; k++) { const Y = d - 0.2 - (k * (d - 0.4)) / 5, X = k % 2 ? 0.12 : 0.42; ctx.lineTo(X, Y); ctx.lineTo(X, Y - (d - 0.4) / 5); }
    ctx.stroke(); ctx.restore();
    body(x + 0.55, y + 0.12, w - 0.68, d - 0.24, z + 0.12, h - 0.12, 0.06, top, side);
    return [0.6, 0.14, w - 0.78, d - 0.28, h];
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

  /** How a part is seen at a moment: how far it has landed, its colours, and what its words stand on. */
  function stateOf(p, t, on) {
    const k = out((t - appear[p.id]) / (stage ? 0.8 : 0.65));
    if (k <= 0) return null;
    const lift = (1 - k) * (stage ? 1.1 : 0.9), tone = C[p.kind] || C.plain;
    const v = valueAt(p.id, t);
    const hot = v ? Math.max(0, 1 - (t - v.at) / 0.9) : 0;
    const a = stage ? Math.min(1, k * 1.6) : k * mix(real ? 0.62 : 0.42, 1, on);
    // A colour that was asked for is that colour; otherwise what the thing is made of, or a tint of its kind.
    const own = p.color || (p.shape && look.finish !== 'neon' && look.finish !== 'lines' ? MADE[p.shape] : null);
    const top = own ? blend(own, lum(own) > 0.5 ? tone : '#FFFFFF', 0.05 * on + 0.2 * hot) : look.finish === 'neon' ? blend('#0A0912', tone, 0.1 + 0.08 * on + 0.2 * hot) : blend(C.body, tone, (film.theme === 'light' ? 0.1 : 0.16) + 0.1 * on + 0.22 * hot);
    const side = own ? blend(own, '#000000', 0.45) : blend(C.side, tone, 0.3);
    const edge = own ? blend(blend(own, lum(own) > 0.18 ? '#000000' : '#FFFFFF', 0.35), tone, p.color ? hot : 0.25 * on + 0.75 * hot) : look.finish === 'neon' ? tone : blend(C.edge, tone, 0.35 + 0.65 * on);
    // Words lie on what is behind a part that can be seen through.
    const behind = look.finish === 'lines' ? blend(C.plate, top, 0.12) : look.finish === 'glass' ? blend(C.plate, top, 0.3) : top;
    const ink = film.paint || own ? inkOn(behind) : C.ink, soft = film.paint || own ? blend(ink, behind, 0.2) : C.soft;
    return { p, k, lift, tone, v, hot, a, on, own, top, side, edge, ink, soft, bright: 1 + on * 0.5 + hot };
  }
  /** Where the words of a part go: x, y, width and depth from its corner, and their height (`shaped` draws to the same measures). */
  function faceOf(p) {
    const { w, d, h } = p, r = Math.min(w, d) / 2;
    switch (p.shape) {
      case 'chip': return [0.28, 0.24, w - 0.56, d - 0.48, h];
      case 'round': return [w / 2 - r * 0.84, d / 2 - r * 0.6, r * 1.68, r * 1.2, h];
      case 'gear': return [w / 2 - r * 0.72, d / 2 - r * 0.52, r * 1.44, r * 1.04, h];
      case 'passive': return [0.47, d * 0.1, w - 0.94, d * 0.8, h + 0.01];
      case 'diode': return [0.36, d * 0.1, w - 1.12, d * 0.8, h + 0.03];
      case 'connector': return [0.12, 0.74, w - 0.24, d - 0.8, h];
      case 'coil': return [0.4, 0.26, w - 0.8, d - 0.52, h + 0.07];
      case 'battery': return [0.12, 0, w - 0.9, d, h];
      case 'panel': return [0.32, 0.32, w - 0.64, d - 0.64, h];
      case 'screen': return [0.18, 0.14, w - 0.36, d - 0.28, h];
      case 'module': return [0.6, 0.14, w - 0.78, d - 0.28, h];
      default: return stage ? [0.1, 0.1, w - 0.2, d - 0.2, h] : [0, 0, w, d, h];
    }
  }
  function drawPart(cam, p, t, on) {
    const s = stateOf(p, t, on);
    if (!s) return;
    shadow(cam, p, s.a, s.lift);
    if (p.shape) shaped(cam, p, s.a, t, s.top, s.side, s.bright, s.edge, s.lift, s.tone); else box(cam, p, s.a, s.top, s.side, s.bright, s.edge, s.lift);
    drawWords(cam, s, s.a, t);
  }
  function drawWords(cam, s, a, t) {
    const { p, lift, tone, v, hot, own, ink, soft } = s, area1 = faceOf(p);
    if (a < 0.02) return;
    // Words lie on the top face, so they turn with the part.
    ctx.save();
    flat(cam, p.x + area1[0], p.y + area1[1], p.z + area1[4] + lift, area1[2] / 2, area1[3] / 2);
    ctx.scale(0.01, 0.01);
    ctx.globalAlpha = a;
    // Seen from the side, letters on the ground look low: they are drawn a little higher.
    const high = stage ? Math.min(1.2, 1 / cam.se) : 1; ctx.scale(1, high);
    const w = area1[2] * 100, h = area1[3] * 100 / high, inner = w - (p.shape ? 10 : 28);
    // Room for a value is made when the first one comes.
    const first = (values[p.id] || [])[0], has = first ? (stage ? ease((t - first.at) / 0.4 + 0.35) : 1) : 0;
    const tall = p.d >= 1.5;
    const name = lines(p.label, Math.min(46, p.d * 30), 650, FONT, inner);
    const room = p.sub && tall ? fitted(p.sub, Math.min(24, name.size * 0.6), 500, FONT, inner) : 0;
    // Letters nobody could read are left out: a round part has little room.
    const small = stage ? 12 * U : 0; let sub = room >= (p.shape ? 13 : 0) && room && room * cam.k / 100 >= small ? { size: room, text: p.sub } : null;
    const vs = first ? Math.min(42, p.d * 27) : 0;
    let height = name.rows.length * name.size * 1.08 + (sub ? sub.size * 1.5 : 0) + vs * 1.55 * has;
    if (sub && stage && sub.size * Math.min(1, (h - 16) / height) * cam.k / 100 < small) { height -= sub.size * 1.5; sub = null; }
    // All of it stays on the part, whatever has to be said.
    const fit = Math.min(1, (h - (stage && !p.shape ? 30 : 16)) / height);
    ctx.translate(w / 2, h / 2); ctx.scale(fit, fit); ctx.translate(-w / 2, -h / 2);
    let y = (h - height) / 2;
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = ink;
    ctx.font = '650 ' + name.size + 'px ' + FONT;
    name.rows.forEach((r) => { ctx.fillText(r, w / 2, y + name.size * 0.56); y += name.size * 1.08; });
    if (sub) { ctx.fillStyle = soft; ctx.font = '500 ' + sub.size + 'px ' + FONT; ctx.fillText(sub.text, w / 2, y + sub.size * 0.75); y += sub.size * 1.5; }
    if (has && v) {
      const text = v.text;
      const size = fitted(text, vs, 600, MONO, inner - 24);
      ctx.font = '600 ' + size + 'px ' + MONO;
      const bw = Math.min(inner, Math.max(ctx.measureText(text).width + 30, 70));
      round(ctx, (w - bw) / 2, y + vs * 0.22, bw, vs * 1.3, 8);
      const plain = film.theme === 'light' ? blend('#FFFFFF', tone, 0.05 + 0.2 * hot) : blend('#060A07', tone, 0.05 + 0.3 * hot);
      ctx.fillStyle = plain; ctx.fill();
      ctx.strokeStyle = alpha(tone, 0.35 + 0.6 * hot); ctx.lineWidth = 1.6; ctx.stroke();
      ctx.fillStyle = film.paint || own ? inkOn(plain) : C.ink;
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
    ctx.strokeStyle = l.kind === 'power' && !real && !C.wires ? blend(C.line, C.power, 0.55) : C.line;
    if (look.finish === 'neon') { ctx.shadowColor = C.line; ctx.shadowBlur = 0.12 * cam.k * (canvas.width / W); }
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

  /** What moves along the wires now, for the stage and for the words. */
  function runsAt(t, i) {
    const s = scenes[i], b = beat[i], tags = [], runs = {};
    (s.flows || []).forEach((f) => {
      const l = linkById[f.link];
      if (!l) return;
      const from = b.from + (f.step - 1) * b.each, u = (t - from) / (b.each * 0.82);
      if (u <= 0) return;
      const whole = lengthOf(l.path), tone = C[(byId[f.back ? l.to : l.from] || {}).kind] || C.compute, fade = u > 1 ? Math.max(0, 1 - (u - 1) / 0.9) : 1;
      if (fade <= 0) return;
      const head = whole * glide(Math.min(u, 1)), tail = u > 1 ? 0 : Math.max(0, head - Math.max(1.6, whole * 0.6)), p = pointAt(f.back ? l.path.slice().reverse() : l.path, head);
      (runs[l.id] = runs[l.id] || []).push({ from: f.back ? whole - tail : tail, to: f.back ? whole - head : head, tone, a: fade, spot: u <= 1.1 ? [p.x, p.y] : null });
      if (u <= 1.02) tags.push({ p, text: f.value || '', tone, k: Math.min(1, u * 6) * (u > 0.93 ? Math.max(0, (1.02 - u) / 0.09) : 1) });
    });
    return { tags, runs };
  }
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
      ctx.fillStyle = C.plate; ctx.fill(); ctx.fillStyle = film.paint ? inkOn(C.plate) : C.soft; ctx.fillText(l.label, q[0], q[1] + size * 0.05);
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
    const w = ctx.measureText(text).width + f * 2.9, h = f * 1.95, tone = basis === 'verified' ? C.good : basis === 'design' ? (film.paint ? C.soft : C.memory) : C.soft, l = right ? x - w : x;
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
      const calm = look.pattern === 'gradient' && y0 ? C.bg2 : C.bg, g = ctx.createLinearGradient(0, y0, 0, y1); g.addColorStop(0, calm); g.addColorStop(film.paint ? 0.8 : 0.72, alpha(calm, film.paint ? 0.97 : 0.92)); g.addColorStop(1, alpha(calm, 0));
      ctx.fillStyle = g; ctx.fillRect(0, Math.min(y0, y1), W, Math.abs(y1 - y0));
    }
    ctx.save(); ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic';
    ctx.globalAlpha = 1; ctx.fillStyle = C.soft; ctx.font = '600 ' + 26 * U + 'px ' + FONT; ctx.fillText(film.title, m, 92 * U);
    badge(s.basis, tall ? m : W - m, tall ? 200 * U : 56 * U, !tall, 1);
    ctx.globalAlpha = a; ctx.fillStyle = C.ink; const size = fitted(s.title, 60 * U * (look.big ? 1.1 : 1), 700, FONT, W - 2 * m - (tall ? 0 : 380 * U)); ctx.font = '700 ' + size + 'px ' + FONT; ctx.fillText(s.title, m, 160 * U);
    ctx.fillStyle = C.ink;
    // The whole sentence is always there: smaller letters before lost words.
    let rows, f = 38 * U * BIG;
    for (const most = tall ? 4 : W < H * 1.4 ? 3 : 2; ; f *= 0.94) { ctx.font = '500 ' + f + 'px ' + FONT; rows = wrap(s.say, Math.min(W - 2 * m, 1500 * U)); if (rows.length <= most || f < 24 * U) break; }
    rows.forEach((r, n) => ctx.fillText(r, m, H - 92 * U - (rows.length - 1 - n) * f * 1.32));
    ctx.globalAlpha = 1;
    const gap = 12 * U, w = (W - 2 * m - gap * (scenes.length - 1)) / scenes.length;
    scenes.forEach((_, n) => { const x = m + n * (w + gap), y = H - 48 * U; round(ctx, x, y, w, 7 * U, 4 * U); ctx.fillStyle = C.edge; ctx.fill(); const k = clamp((t - starts[n]) / scenes[n].seconds, 0, 1); if (k > 0) { round(ctx, x, y, Math.max(7 * U, w * k), 7 * U, 4 * U); ctx.fillStyle = C.on; ctx.fill(); } });
    ctx.restore();
  }

  // ----------------------------------------------------------------------------------------------------- what is behind
  /** The same places every time: a film looks the same whenever it is drawn. */
  const chance = (n) => { let x = Math.imul(n ^ (n >>> 15), 2246822519) + 1; x = Math.imul(x ^ (x >>> 13), 3266489917); return ((x ^ (x >>> 16)) >>> 0) / 4294967296; };
  let still = null, stillFor = '';
  function pattern() {
    const key = W + ' ' + H + ' ' + canvas.width;
    if (still && stillFor === key) return still;
    stillFor = key; still = document.createElement('canvas'); still.width = canvas.width; still.height = canvas.height;
    const c = still.getContext('2d'); c.scale(canvas.width / W, canvas.height / H);
    c.strokeStyle = c.fillStyle = C.ink;
    const n = 54 * U;
    if (look.pattern === 'grid') for (const [step, a] of [[n / 3, 0.045], [n, 0.11]]) { c.globalAlpha = a; c.lineWidth = Math.max(0.6, 1.2 * U); c.beginPath(); for (let x = (W / 2) % step; x < W; x += step) { c.moveTo(x, 0); c.lineTo(x, H); } for (let y = (H / 2) % step; y < H; y += step) { c.moveTo(0, y); c.lineTo(W, y); } c.stroke(); }
    if (look.pattern === 'dots') { c.globalAlpha = 0.16; for (let x = (W / 2) % (n * 0.7); x < W; x += n * 0.7) for (let y = (H / 2) % (n * 0.7); y < H; y += n * 0.7) { c.beginPath(); c.arc(x, y, 1.9 * U, 0, 7); c.fill(); } }
    if (look.pattern === 'circuit') {
      c.globalAlpha = 0.13; c.lineWidth = 2.6 * U; c.lineJoin = 'round'; const m = 46 * U;
      for (let k = 0; k < 90; k++) {
        let x = Math.round((chance(k * 7 + 1) * W) / m) * m, y = Math.round((chance(k * 7 + 2) * H) / m) * m; const s = chance(k * 7 + 3) > 0.5 ? 1 : -1, v = chance(k * 7 + 4) > 0.5 ? 1 : -1;
        c.beginPath(); c.arc(x, y, 5 * U, 0, 7); c.stroke(); c.beginPath(); c.moveTo(x + s * 5 * U, y); x += s * m * (1 + Math.floor(chance(k * 7 + 5) * 3)); c.lineTo(x, y); x += s * m * 0.5; y += v * m * 0.5; c.lineTo(x, y); y += v * m * (1 + Math.floor(chance(k * 7 + 6) * 3)); c.lineTo(x, y); c.stroke(); c.beginPath(); c.arc(x, y, 5 * U, 0, 7); c.fill();
      }
    }
    return still;
  }
  function backdrop(t, a) {
    ctx.globalAlpha = a;
    if (look.pattern === 'gradient') { const g = ctx.createLinearGradient(0, 0, 0, H); g.addColorStop(0, C.bg); g.addColorStop(1, C.bg2); ctx.fillStyle = g; }
    else if (look.pattern === 'glow') { const g = ctx.createRadialGradient(W * 0.5, H * 0.42, 0, W * 0.5, H * 0.42, Math.max(W, H) * 0.75); g.addColorStop(0, C.bg2); g.addColorStop(1, C.bg); ctx.fillStyle = g; }
    else ctx.fillStyle = C.bg;
    ctx.fillRect(0, 0, W, H);
    if (look.pattern === 'grid' || look.pattern === 'dots' || look.pattern === 'circuit') ctx.drawImage(pattern(), 0, 0, W, H);
    if (look.pattern === 'stars') {
      ctx.save(); ctx.fillStyle = C.ink;
      for (let k = 0; k < 170; k++) { const near = chance(k * 5 + 3); ctx.globalAlpha = a * (0.25 + 0.6 * near) * (0.75 + 0.25 * Math.sin(t * (0.8 + near) + k)); ctx.beginPath(); ctx.arc(chance(k * 5 + 1) * W, chance(k * 5 + 2) * H, (0.8 + 1.7 * near * near) * U, 0, 7); ctx.fill(); }
      ctx.restore();
    }
  }

  /** The board on its stage. Behind a chart it stays, out of focus and dark. */
  function staged(t, i, s, u, on, board) {
    const cam = cameraAt(t), q = canvas.width / W, states = [], ground = parts.find((p) => p.plate);
    parts.forEach((p) => { if (!p.plate && appear[p.id] !== undefined && appear[p.id] <= t) { const x = stateOf(p, t, on(p.id)); if (x) states.push(x); } });
    const depth = (p) => (p.x + p.w / 2) * cam.sa + (p.y + p.d / 2) * cam.ca;
    states.sort((a, b) => a.p.z - b.p.z || depth(a.p) - depth(b.p));
    const { tags, runs } = runsAt(t, i);
    const wires = links.map((l) => ({ l, k: ease((t - linkAt[l.id]) / 0.7), on: Math.min(on(l.from), on(l.to)), color: l.kind === 'power' && !real && !C.wires ? blend(C.line, C.power, 0.55) : C.line, runs: (runs[l.id] || []).slice(-3) })).filter((l) => l.k > 0);
    // What the scene is about stays sharp; around it the lens is soft.
    const about = (x) => { const f = x && focusOf(x); return f && x.zoom !== false && DRAWN(x) ? f : null; }, m = i ? glide(u / 1.1) : 1, near = about(s), was = i ? about(scenes[i - 1]) : near;
    const edges = (f) => { const e = [Infinity, Infinity, -Infinity, -Infinity]; (f || []).forEach((id) => { const p = byId[id]; if (p) for (const x of [p.x, p.x + p.w]) for (const y of [p.y, p.y + p.d]) for (const z of [p.z, p.z + p.h]) { const o = project(cam, x, y, z); e[0] = Math.min(e[0], o[0]); e[1] = Math.min(e[1], o[1]); e[2] = Math.max(e[2], o[0]); e[3] = Math.max(e[3], o[1]); } }); return e; };
    const full = [0, 0, W, H], A = was ? edges(was) : full, B = near ? edges(near) : full, keep = A.map((v, n) => mix(v, B[n], m)), pad = 26 * U;
    const soft = 0.85 * mix(was ? 1 : 0, near ? 1 : 0, m) * (cam.lean > 0.04 ? 1 : 0.5), k = ease((t - (appear[ground && ground.id] ?? 0) + 0.2) / 0.8);
    const ok = stage.render({
      t, w: canvas.width, h: canvas.height, W, H, cx: area.x + area.w / 2, cy: area.y + area.h / 2, cam, samples: slow > 1 ? 1 : 4, thin: 0.9 * U / cam.k, soft: board < 0.99 ? 1 + (1 - board) * 0.95 : soft, keep: [keep[0] - pad, keep[1] - pad, keep[2] + pad, keep[3] + pad],
      plate: { a: k, top: C.plate, side: C.plate2, rim: C.rim, dot: C.dot, tint: blend(C.plate, '#000000', film.theme === 'light' ? 0.04 : 0.45) }, links: wires,
      parts: states.map((x) => ({ p: x.p, lift: x.lift, a: x.a, on: x.on, hot: x.hot, top: x.top, side: x.side, edge: x.edge, tone: x.tone, turn: t * 0.7 * (parts.indexOf(x.p) % 2 ? 1 : -1) + (parts.indexOf(x.p) % 2 ? Math.PI / 14 : 0) })),
    });
    if (!ok) return false;
    ctx.save(); ctx.globalAlpha = mix(film.theme === 'light' ? 0.3 : 0.42, 1, board); ctx.drawImage(stage.canvas, 0, 0, W, H); ctx.restore();
    void q;
    if (board > 0.5) {
      const show = (board - 0.5) * 2;
      if (ground && ground.label && k > 0.5) { ctx.save(); flat(cam, ground.x, ground.y + ground.d, ground.z + ground.h, 0.4, -0.3); ctx.globalAlpha = 0.9 * show * (1 - 0.6 * Math.min(1, soft)); ctx.scale(0.01, 0.01); ctx.fillStyle = C.faint; ctx.textAlign = 'left'; ctx.textBaseline = 'alphabetic'; ctx.font = '600 26px ' + FONT; ctx.fillText(ground.label, 34, -20); ctx.restore(); }
      states.forEach((x) => {
        const o = project(cam, x.p.x + x.p.w / 2, x.p.y + x.p.d / 2, x.p.z + x.p.h), away = Math.max(keep[0] - o[0], keep[1] - o[1], o[0] - keep[2], o[1] - keep[3], 0) / (0.3 * H);
        drawWords(cam, x, show * x.a * mix(0.4 * (1 - 0.8 * soft * clamp(away, 0, 1)), 1, x.on), t);
      });
      ctx.save(); ctx.globalAlpha = show; drawWidths(cam, t, s, on); if (show > 0.98) drawTags(cam, tags); ctx.restore();
    }
    return true;
  }

  function draw(t) {
    t = clamp(t, 0, total - 1e-4);
    ctx.setTransform(canvas.width / W, 0, 0, canvas.height / H, 0, 0);
    backdrop(t, 1);
    const i = sceneAt(t), s = scenes[i], u = t - starts[i], tall = H > W * 1.1;
    area = video ? { x: 84 * U, y: (tall ? 290 : 205) * U, w: W - 168 * U, h: H - (tall ? 620 : W < H * 1.4 ? 450 : 400) * U } : { x: 10, y: 10, w: W - 20, h: H - 20 };
    // How much each part matters now, fading from the last scene's focus.
    const m = i ? ease(u / 0.7) : 1, now = focusOf(s), then = i ? focusOf(scenes[i - 1]) : now;
    const weight = (f, id) => (!f || f.includes(id) ? 1 : 0);
    const on = (id) => mix(weight(then, id), weight(now, id), m);
    const chart = (x) => (x && !DRAWN(x) ? 1 : 0), board = 1 - mix(chart(scenes[i - 1]), chart(s), ease(u / 0.55));
    let board0 = true;
    if (stage && parts.length) {
      if (staged(t, i, s, u, on, board)) board0 = false; else { stage = null; draw(t); return; }
    }
    if (board0 && board > 0.01 && parts.length) {
      const cam = cameraAt(t);
      ctx.save(); ctx.globalAlpha = 1;
      const seen = parts.filter((p) => appear[p.id] !== undefined && appear[p.id] <= t);
      const depth = (p) => (p.x + p.w / 2) * cam.sa + (p.y + p.d / 2) * cam.ca;
      parts.filter((p) => p.plate).forEach((p) => { const k = ease((t - (appear[p.id] ?? 0) + 0.2) / 0.6); if (k > 0) drawPlate(cam, p, k, t); });
      links.forEach((l) => drawLink(cam, l, t, Math.min(on(l.from), on(l.to)), i));
      const tags = drawFlows(cam, t, i);
      seen.filter((p) => !p.plate).sort((a, b) => a.z - b.z || depth(a) - depth(b)).forEach((p) => drawPart(cam, p, t, on(p.id)));
      drawWidths(cam, t, s, on);
      drawTags(cam, tags);
      ctx.restore();
      if (board < 0.99) { ctx.save(); backdrop(t, 1 - board); ctx.restore(); }
    }
    const show = (x, a, v) => { if (!x || a <= 0.01) return; if (x.wave) drawWave(x.wave, a, v, area); else if (x.plot) drawPlot(x.plot, a, v, area); else if (x.result) drawResult(x.result, a, v, area); };
    if (i && u < 0.4) show(scenes[i - 1], 1 - ease(u / 0.35), 1);
    show(s, ease((u - 0.15) / 0.5), u / s.seconds);
    if (video) around(t, i);
    else if (film.tape) taped(t);
  }

  /** The picture of an old video tape: soft, its colours late and smeared, grain, white specks and a torn bottom edge. */
  let soft1 = null, soft2 = null, grain = null;
  function taped(t) {
    const k = { tape_light: 0.5, tape: 1, tape_worn: 1.8 }[film.tape] || 1, w = canvas.width, h = canvas.height, n = Math.floor(t * 30), px = Math.max(1, Math.min(w, h) / 480);
    const small = (c, tw) => { c = c || document.createElement('canvas'); const x = Math.max(8, Math.round(tw)), y = Math.max(8, Math.round(h / px)); if (c.width !== x || c.height !== y) { c.width = x; c.height = y; } const g = c.getContext('2d'); g.drawImage(canvas, 0, 0, x, y); return c; };
    if (!grain) {
      grain = document.createElement('canvas'); grain.width = grain.height = 256;
      const g = grain.getContext('2d'), d = g.createImageData(256, 256);
      for (let i = 0; i < 65536; i++) { const v = 128 + 200 * (chance(i * 3 + 1) - 0.5); d.data[i * 4] = v + 50 * (chance(i * 3 + 2) - 0.5); d.data[i * 4 + 1] = v; d.data[i * 4 + 2] = v + 70 * (chance(i * 3 + 3) - 0.5); d.data[i * 4 + 3] = 255; }
      g.putImageData(d, 0, 0);
    }
    soft1 = small(soft1, w / px / 1.7); soft2 = small(soft2, w / px / 9);
    ctx.save(); ctx.setTransform(1, 0, 0, 1, 0, 0); ctx.imageSmoothingEnabled = true;
    ctx.globalAlpha = 0.55 + 0.12 * k; ctx.drawImage(soft1, 0, 0, w, h);
    ctx.globalAlpha = 1; ctx.globalCompositeOperation = 'color'; ctx.drawImage(soft2, 3 * k * px, px, w, h);
    ctx.globalCompositeOperation = 'overlay'; ctx.globalAlpha = Math.min(0.6, 0.24 * k);
    const gw = 256 * px * 2.2, gh = 256 * px;
    for (let x = -chance(n * 2 + 7) * gw; x < w; x += gw) for (let y = -chance(n * 2 + 8) * gh; y < h; y += gh) ctx.drawImage(grain, x, y, gw, gh);
    ctx.globalCompositeOperation = 'source-over'; ctx.fillStyle = '#FFFFFF';
    for (let j = 0; j < 3 * k * k; j++) if (chance(n * 11 + j * 3) < 0.4) { ctx.globalAlpha = 0.35 + 0.4 * chance(n + j); ctx.fillRect(chance(n * 7 + j * 5) * w, Math.floor(chance(n * 13 + j * 9) * h / px) * px, (5 + 24 * chance(n * 3 + j)) * px, px); }
    ctx.globalAlpha = 1;
    if (k >= 1) for (let j = 0, rows = Math.round(6 * k); j < rows; j++) { const y = Math.round(h - (rows - j) * px); ctx.drawImage(canvas, 0, y, w, Math.ceil(px), Math.pow((j + 1) / rows, 1.5) * w * 0.08 + 4 * px * (chance(n * 17 + j) - 0.5), y, w, Math.ceil(px)); }
    ctx.restore();
  }

  function resize() {
    if (video) { W = film.width; H = film.height; U = Math.min(W, H) / 1080; canvas.width = W; canvas.height = H; return; }
    const r = canvas.getBoundingClientRect(), q = Math.min([2, 1.5, 1, 1][slow], window.devicePixelRatio || 1);
    W = Math.max(200, r.width); H = Math.max(150, r.height); U = clamp(Math.min(W, H) / 900, 0.55, 1);
    canvas.width = Math.round(W * q); canvas.height = Math.round(H * q);
  }

  const ready = (document.fonts && document.fonts.load ? Promise.all(['500', '600', '650', '700'].map((w) => document.fonts.load(w + " 20px 'Inter Tight'")).concat(document.fonts.load("600 20px 'IBM Plex Mono'"))) : Promise.resolve()).catch(() => {});
  resize();
  window.aroFilm = { seconds: total, starts, draw: (t) => draw(t + (film.from || 0)), ready };

  if (video) {
    // HyperFrames asks for each frame by its time.
    const length = film.length || total;
    let at = 0, drawn = null;
    // It asks for each moment three times, once a thousandth of a second away; one picture is enough.
    const line = { seek: (t) => { at = Number(t) || 0; if (drawn === null || Math.abs(at - drawn) > 0.0015) { drawn = at; window.aroFilm.draw(at); } return line; }, totalTime: (t) => (t === undefined ? at : line.seek(t)), time: (t) => (t === undefined ? at : line.seek(t)), duration: () => length, totalDuration: () => length, pause: (t) => { if (t !== undefined) line.seek(t); return line; }, play: () => line, paused: () => true, timeScale: () => 1, getChildren: () => [], kill: () => {} };
    window.__timelines = window.__timelines || {};
    window.__timelines.root = line;
    window.aroFilm.draw(0);
    ready.then(() => { drawn = at; window.aroFilm.draw(at); });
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
    // Before the first play the scene is shown as it will look, not its empty first moment.
    draw(time === 0 && !playing ? scenes[0].seconds * 0.8 : time);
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
    // A device that can't keep up gets fewer points, then softer edges, then the flat drawing. The first pictures take longer anywhere.
    if (stage && ++frames > 6) { late += now - last > 55 ? 1 : late > 0 ? -0.5 : 0; if (late > 10) { late = 0; frames = 0; if (++slow > 3) { slow = 3; stage = null; } resize(); } }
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
