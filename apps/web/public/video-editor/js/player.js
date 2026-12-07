// Live preview engine. Soundtracks play through Web Audio from the same decoded buffers the exporter mixes, so the
// preview is sample-exact after any seek, and while playing the clock follows what is actually coming out of the
// speakers (AudioContext output timestamp). A tap therefore records the moment the user heard, not a free-running
// timer. <video> elements (clip sound/pictures) follow that clock.
import { clamp } from './util.js';
import { store, layout, duration } from './store.js';
import { Renderer, levelAt } from './render.js';
import { mediaUrl, audioContext, audioBufferOf } from './media.js';
import { clipPositionAt } from './line-images.js';

export class Player {
  constructor(canvas) {
    this.canvas = canvas; this.ctx = canvas.getContext('2d'); this.renderer = new Renderer();
    this.time = 0; this.playing = false; this.dirty = true; this.onTime = () => {}; this.onState = () => {};
    this.videos = new Map(); this.images = new Map(); this.audios = new Map(); this.lineVideos = new Map(); this.lineVideosUsed = new Set();
    this.last = 0; this.lastFix = 0; this.raf = 0; this.active = false;
    this.bufs = new Map(); this.wa = null;   // decoded soundtrack buffers; active Web Audio schedule
    this._loop = this._loop.bind(this);
  }
  start() { if (!this.active) { this.active = true; this.last = performance.now(); this.raf = requestAnimationFrame(this._loop); } }
  stop() {
    this.active = false; cancelAnimationFrame(this.raf); this.pause(); this.bufs.clear();
    for (const v of this.videos.values()) { v.pause(); v.removeAttribute('src'); v.load(); }
    for (const a of this.audios.values()) { a.pause(); a.removeAttribute('src'); a.load(); }
    this.videos.clear(); this.images.clear(); this.audios.clear(); this.time = 0;
  }
  invalidate() { this.dirty = true; }
  get duration() { return store.project ? duration(store.project) : 0; }

  resize() {
    const p = store.project; if (!p) return;
    const s = 960 / Math.max(p.width, p.height), w = Math.round(p.width * s / 2) * 2, h = Math.round(p.height * s / 2) * 2;
    if (this.canvas.width !== w || this.canvas.height !== h) { this.canvas.width = w; this.canvas.height = h; }
    this.canvas.style.aspectRatio = `${p.width} / ${p.height}`; this.dirty = true;
  }

  play() {
    if (this.playing || this.duration <= 0) return;
    if (this.time >= this.duration - 0.03) this.time = 0;
    this.playing = true; this.last = performance.now();
    this._startWA();
    this.onState(true);
  }
  pause() { if (!this.playing) return; this.playing = false; this._stopWA(); this._sync(); this.onState(false); this.dirty = true; }
  toggle() { this.playing ? this.pause() : this.play(); }
  seek(t) {
    this.time = clamp(t, 0, Math.max(0, this.duration)); this.dirty = true; this.lastFix = 0;
    if (this.playing && this.wa) { this._stopWA(); this._startWA(); }
    this.onTime(this.time);
  }

  /** Starts decoding every soundtrack so playback can use exact Web Audio. Safe to call repeatedly. */
  warmAudio() {
    const p = store.project; if (!p) return;
    for (const a of p.audio) {
      const m = store.media.get(a.mediaId);
      if (m && !this.bufs.has(m.id)) { this.bufs.set(m.id, undefined); audioBufferOf(m).then(b => { this.bufs.set(m.id, b || null); }); }
    }
  }
  _audioSig(p) { return JSON.stringify(p.audio.map(a => [a.id, a.mediaId, a.start, a.in, a.out, a.volume, a.fadeIn, a.fadeOut])); }
  _startWA() {
    const p = store.project; if (!p || !p.audio.length) return;
    this.warmAudio();
    if (!p.audio.every(a => this.bufs.get(a.mediaId))) return;   // still decoding: element fallback
    let ctx; try { ctx = audioContext(); ctx.resume?.(); } catch { return; }
    const t0 = ctx.currentTime + 0.06, base = this.time, nodes = [];
    for (const a of p.audio) {
      const buf = this.bufs.get(a.mediaId), len = a.out - a.in, off = base - a.start;
      if (off >= len) continue;
      const pos = Math.max(0, off), when = t0 + Math.max(0, -off), dur = len - pos;
      const src = ctx.createBufferSource(), g = ctx.createGain();
      src.buffer = buf; src.connect(g); g.connect(ctx.destination);
      const volAt = x => a.volume * (a.fadeIn > 0 ? clamp(x / a.fadeIn, 0, 1) : 1) * (a.fadeOut > 0 ? clamp((len - x) / a.fadeOut, 0, 1) : 1);
      g.gain.setValueAtTime(volAt(pos), when);
      if (a.fadeIn > 0 && pos < a.fadeIn) g.gain.linearRampToValueAtTime(volAt(a.fadeIn), when + (a.fadeIn - pos));
      if (a.fadeOut > 0) { const fs = Math.max(pos, len - a.fadeOut); g.gain.setValueAtTime(volAt(fs), when + (fs - pos)); g.gain.linearRampToValueAtTime(0, when + dur); }
      src.start(when, a.in + pos, dur); nodes.push(src);
    }
    this.wa = { ctx, t0, base, nodes, sig: this._audioSig(p) };
    for (const el of this.audios.values()) if (!el.paused) el.pause();
  }
  _stopWA() {
    if (!this.wa) return;
    for (const n of this.wa.nodes) { try { n.stop(); } catch { /* already stopped */ } }
    this.wa = null;
  }
  /** Timeline position of the sound the listener hears right now. */
  _heard() {
    const { ctx, t0, base } = this.wa;
    let ct = ctx.currentTime - (ctx.outputLatency || ctx.baseLatency || 0);
    try { const ts = ctx.getOutputTimestamp?.(); if (ts && ts.contextTime > 0 && ts.contextTime <= ctx.currentTime) ct = ts.contextTime; } catch { /* optional API */ }
    return base + Math.max(0, ct - t0);
  }

  _video(id) {
    let v = this.videos.get(id);
    if (!v) {
      const m = store.media.get(id); if (!m) return null;
      v = document.createElement('video'); v.playsInline = true; v.preload = 'auto'; v.src = mediaUrl(m);
      const inval = () => this.invalidate();
      v.addEventListener('seeked', inval); v.addEventListener('loadeddata', inval); v.addEventListener('canplay', inval);
      this.videos.set(id, v);
    }
    return v;
  }
  _image(id) {
    let im = this.images.get(id);
    if (!im) {
      const m = store.media.get(id), url = m ? mediaUrl(m) : String(id).startsWith('assets/') ? id : null;   // built-in template photos are app files
      if (!url) return null; im = new Image(); im.onload = () => this.invalidate(); im.src = url; this.images.set(id, im);
    }
    return im;
  }
  /** Muted video behind a lyric line, kept at the right moment of its (looping) clip. */
  getLineVideo = (w, tMs) => {
    let v = this.lineVideos.get(w.video);
    if (!v) {
      const m = store.media.get(w.video); if (!m) return null;
      v = document.createElement('video'); v.muted = true; v.playsInline = true; v.preload = 'auto'; v.src = mediaUrl(m);
      const inval = () => this.invalidate();
      v.addEventListener('seeked', inval); v.addEventListener('loadeddata', inval);
      this.lineVideos.set(w.video, v);
    }
    this.lineVideosUsed.add(w.video);
    const want = clipPositionAt(w, tMs) / 1000;
    if (this.playing) {
      if (Math.abs(v.currentTime - want) > 0.3) v.currentTime = want;
      if (v.paused) v.play().catch(() => {});
    } else {
      if (!v.paused) v.pause();
      if (Math.abs(v.currentTime - want) > 0.04) v.currentTime = want;
    }
    return v.readyState >= 2 && v.videoWidth ? { img: v, w: v.videoWidth, h: v.videoHeight } : null;
  };
  getPhoto = (id) => { const im = this._image(id); return im?.complete && im.naturalWidth ? { img: im, w: im.naturalWidth, h: im.naturalHeight } : null; };
  getSource = (clip) => {
    if (clip.kind === 'image') { const im = this._image(clip.mediaId); return im?.complete && im.naturalWidth ? { img: im, w: im.naturalWidth, h: im.naturalHeight } : null; }
    const v = this._video(clip.mediaId);
    return v && v.readyState >= 2 && v.videoWidth ? { img: v, w: v.videoWidth, h: v.videoHeight } : null;
  };

  _sync() {
    const p = store.project; if (!p) return;
    const L = layout(p), t = this.time, e = L.find(x => t >= x.start && t < x.end), now = performance.now();
    const activeId = e && e.clip.kind === 'video' ? e.clip.mediaId : null;
    for (const [id, v] of this.videos) if (id !== activeId && !v.paused) v.pause();
    if (activeId) {
      const c = e.clip, v = this._video(activeId);
      if (v) {
        const want = clamp(c.in + (t - e.start) * c.speed, 0, Math.max(0, (v.duration || c.out) - 0.02));
        v.muted = !!c.muted; v.volume = clamp(c.volume, 0, 1); v.playbackRate = clamp(c.speed, 0.25, 4);
        const diff = Math.abs(v.currentTime - want);
        if (this.playing) {
          if (diff > 0.18 && now - this.lastFix > 700 && !v.seeking) { v.currentTime = want; this.lastFix = now; }
          if (v.paused) v.play().catch(() => {});
        } else {
          if (!v.paused) v.pause();
          if (diff > 0.012 && !v.seeking) v.currentTime = want;
        }
      }
      // Pre-roll the next clip so the cut is seamless.
      const nx = L[e.index + 1];
      if (this.playing && nx && nx.clip.kind === 'video' && nx.clip.mediaId !== activeId && e.end - t < 1.2) {
        const nv = this._video(nx.clip.mediaId);
        if (nv && nv.paused && !nv.seeking && Math.abs(nv.currentTime - nx.clip.in) > 0.05) nv.currentTime = nx.clip.in;
      }
    }
    if (this.wa && this.playing && this.wa.sig !== this._audioSig(p)) { this._stopWA(); this._startWA(); }   // edited while playing
    const live = new Set();
    for (const a of p.audio) {
      if (this.wa) { live.add(a.id); const el = this.audios.get(a.id); if (el && !el.paused) el.pause(); continue; }
      live.add(a.id); let el = this.audios.get(a.id);
      const m = store.media.get(a.mediaId); if (!m) continue;
      if (!el) { el = new Audio(); el.preload = 'auto'; el.src = mediaUrl(m); this.audios.set(a.id, el); }
      const lt = t - a.start, len = a.out - a.in, on = lt >= 0 && lt < len;
      if (!on || !this.playing) { if (!el.paused) el.pause(); if (on && Math.abs(el.currentTime - (a.in + lt)) > 0.05 && !el.seeking) el.currentTime = a.in + lt; continue; }
      let vol = a.volume;
      if (a.fadeIn > 0) vol *= clamp(lt / a.fadeIn, 0, 1);
      if (a.fadeOut > 0) vol *= clamp((len - lt) / a.fadeOut, 0, 1);
      el.volume = clamp(vol, 0, 1);
      if (Math.abs(el.currentTime - (a.in + lt)) > 0.2 && !el.seeking) el.currentTime = a.in + lt;
      if (el.paused) el.play().catch(() => {});
    }
    for (const [id, el] of this.audios) if (!live.has(id)) { el.pause(); el.removeAttribute('src'); this.audios.delete(id); }
  }

  _loop(now) {
    if (!this.active) return;
    this.raf = requestAnimationFrame(this._loop);
    const p = store.project; if (!p) return;
    if (this.playing) {
      if (!this.wa && p.audio.length && p.audio.every(a => this.bufs.get(a.mediaId))) this._startWA();   // decoding finished
      this.time = this.wa ? Math.max(this.time, this._heard()) : this.time + Math.min(0.1, (now - this.last) / 1000);
      if (this.time >= this.duration) { this.time = this.duration; this.playing = false; this.onState(false); }
      this.onTime(this.time); this.dirty = true;
    }
    this.last = now;
    if (!this.dirty) return;
    this.dirty = false;
    this._sync();
    this.draw();
  }
  draw() {
    const p = store.project; if (!p) return;
    this.lineVideosUsed.clear();
    this.renderer.render(this.ctx, this.canvas.width, this.canvas.height, p, this.time, this.getSource,
      { level: levelAt(p, store.media, this.time), dur: this.duration, getPhoto: this.getPhoto, getLineVideo: this.getLineVideo });
    for (const [id, v] of this.lineVideos) if (!this.lineVideosUsed.has(id) && !v.paused) v.pause();
  }
  snapshot(max = 360) {
    const s = max / Math.max(this.canvas.width, this.canvas.height), c = document.createElement('canvas');
    c.width = Math.round(this.canvas.width * s); c.height = Math.round(this.canvas.height * s);
    try { c.getContext('2d').drawImage(this.canvas, 0, 0, c.width, c.height); return c.toDataURL('image/jpeg', 0.7); } catch { return ''; }
  }
}
