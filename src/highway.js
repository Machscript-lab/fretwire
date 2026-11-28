// Canvas renderer: scrolling string lanes (tab orientation: high e on top),
// fret-number gems flowing right-to-left into a hit line, plus a fretboard hint.
import { chordLabel } from './tab.js';

export const STRING_COLORS = ['#ff2a6d', '#d1f700', '#00f0ff', '#ff9a1f', '#8b5cff', '#4d8bff', '#ff6bd5'];
const C = { bg: '#05050a', lane: '#1c2340', dim: '#5a6a8a', text: '#e6f1ff', cyan: '#00f0ff', good: '#3dff8b', bad: '#ff2a6d', surface: '#0d0f1a' };

function rr(g, x, y, w, h, r) { g.beginPath(); g.moveTo(x + r, y); g.arcTo(x + w, y, x + w, y + h, r); g.arcTo(x + w, y + h, x, y + h, r); g.arcTo(x, y + h, x, y, r); g.arcTo(x, y, x + w, y, r); g.closePath(); }

export class Highway {
  constructor(canvas) { this.c = canvas; this.g = canvas.getContext('2d'); this.dpr = 1; this.resize(); }
  resize() {
    const r = this.c.getBoundingClientRect();
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = Math.max(1, r.width); this.h = Math.max(1, r.height);
    this.c.width = Math.round(this.w * this.dpr); this.c.height = Math.round(this.h * this.dpr);
  }
  // state: { now, cur, judged: Map(i -> 'hit'|'miss'|'late'), flash, zoom, mode, range:[a,b] }
  draw(song, st) {
    const { g, w, h } = this;
    g.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    g.fillStyle = C.bg; g.fillRect(0, 0, w, h);
    const n = song.nStrings;
    const top = 30, bottom = h - 14;
    const laneH = (bottom - top) / n;
    const y = (s) => top + (s + 0.5) * laneH;
    const hitX = Math.round(Math.min(160, w * 0.2));
    const gemH = Math.min(30, laneH * 0.82), gemW = Math.max(26, gemH * 1.05);
    // px per song-second: wide enough that this song's fast notes never overlap
    if (song !== this._song) { this._song = song; const gaps = song.events.slice(1).map((e, i) => e.t - song.events[i].t).filter((g) => g > 0.02).sort((a, b) => a - b); this._gap = gaps[Math.floor(gaps.length * 0.1)] || 0.25; }
    const pps = Math.max(170 * (st.zoom || 1) * Math.max(0.6, Math.min(1.2, w / 700)), (gemW + 8) / this._gap);
    this.pps = pps;
    const X = (t) => hitX + (t - st.now) * pps;
    const t0 = st.now - hitX / pps - 0.5, t1 = st.now + (w - hitX) / pps + 0.5;

    // measures + beat ticks
    g.font = '600 11px "JetBrains Mono", monospace'; g.textBaseline = 'middle';
    song.measures.forEach((m, i) => {
      const next = song.measures[i + 1]?.t ?? song.length;
      if (next < t0 || m.t > t1) return;
      const inRange = i >= st.range[0] && i <= st.range[1];
      const x = X(m.t);
      g.strokeStyle = inRange ? '#2a3560' : '#141829'; g.lineWidth = 2;
      g.beginPath(); g.moveTo(x, top - 6); g.lineTo(x, bottom); g.stroke();
      g.fillStyle = inRange ? C.dim : '#2a3354'; g.fillText(String(i + 1), x + 4, top - 14);
      const beatSec = (next - m.t) / m.beats;
      g.strokeStyle = '#10152a'; g.lineWidth = 1;
      for (let b = 1; b < m.beats - 0.01; b++) { const bx = X(m.t + b * beatSec); g.beginPath(); g.moveTo(bx, top); g.lineTo(bx, bottom); g.stroke(); }
    });
    // strings
    for (let s = 0; s < n; s++) {
      g.strokeStyle = STRING_COLORS[s] + '55'; g.lineWidth = 1 + s * 0.35;
      g.beginPath(); g.moveTo(0, y(s)); g.lineTo(w, y(s)); g.stroke();
    }
    // string names at left
    g.font = '700 11px "JetBrains Mono", monospace'; g.textAlign = 'left';
    const NN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
    for (let s = 0; s < n; s++) { g.fillStyle = STRING_COLORS[s]; g.fillText(NN[song.tuning[s] % 12], 6, y(s)); }

    // hit line
    g.save(); g.shadowColor = C.cyan; g.shadowBlur = 14; g.strokeStyle = C.cyan; g.lineWidth = 3;
    g.beginPath(); g.moveTo(hitX, top - 8); g.lineTo(hitX, bottom + 4); g.stroke(); g.restore();

    // events (draw far to near so the current one is on top)
    const evs = song.events;
    let lo = 0, hi = evs.length;
    while (lo < hi) { const mid = (lo + hi) >> 1; if (evs[mid].t + (evs[mid].tail || evs[mid].dur) < t0) lo = mid + 1; else hi = mid; }
    const vis = [];
    for (let i = lo; i < evs.length && evs[i].t < t1; i++) vis.push(evs[i]);
    for (let k = vis.length - 1; k >= 0; k--) {
      const e = vis[k];
      const x = X(e.t);
      const inRange = e.m >= st.range[0] && e.m <= st.range[1];
      const j = st.judged.get(e.i);
      const isCur = e.i === st.cur;
      const alpha = !inRange ? 0.25 : j === 'miss' ? 0.45 : 1;
      g.globalAlpha = alpha;
      // sustain tails
      const sus = e.tail || 0;
      if (sus > 0.3) for (const nt of e.notes) { g.fillStyle = STRING_COLORS[nt.s] + '40'; g.fillRect(x, y(nt.s) - 4, sus * pps, 8); }
      // chord bar
      if (e.notes.length > 1) {
        const ys = e.notes.map((nt) => y(nt.s));
        g.fillStyle = '#ffffff22'; g.fillRect(x - 3, Math.min(...ys), 6, Math.max(...ys) - Math.min(...ys));
        const lab = chordLabel(e.midis);
        if (lab && (k === 0 || chordLabel(vis[k - 1]?.midis || []) !== lab || isCur)) {
          g.font = '700 13px Rajdhani, sans-serif'; g.textAlign = 'center'; g.fillStyle = isCur ? C.text : C.dim;
          g.fillText(lab, x, Math.min(...ys) - gemH / 2 - 9);
        }
      }
      for (const nt of e.notes) {
        const col = j === 'hit' ? C.good : j === 'miss' ? C.bad : STRING_COLORS[nt.s];
        const gy = y(nt.s);
        g.save();
        if (isCur || j === 'hit') { g.shadowColor = col; g.shadowBlur = isCur ? 18 : 10; }
        rr(g, x - gemW / 2, gy - gemH / 2, gemW, gemH, 6);
        g.fillStyle = j === 'hit' ? '#0c2a1a' : C.surface; g.fill();
        g.lineWidth = isCur ? 3 : 2; g.strokeStyle = col; g.stroke();
        g.restore();
        g.fillStyle = j === 'hit' ? C.good : C.text;
        g.font = `700 ${Math.round(gemH * 0.62)}px "JetBrains Mono", monospace`; g.textAlign = 'center';
        g.fillText(nt.dead ? 'x' : String(nt.f), x, gy + 1);
        if (nt.slide) { g.fillStyle = C.dim; g.font = '700 11px monospace'; g.fillText('/', x - gemW / 2 - 5, gy); }
      }
      if (e.pm) { g.fillStyle = C.dim; g.font = '600 10px "JetBrains Mono", monospace'; g.textAlign = 'center'; g.fillText('PM', x, bottom + 6); }
      g.globalAlpha = 1;
    }
    // flash feedback at the hit line
    if (st.flash && st.flash.until > performance.now()) {
      const a = (st.flash.until - performance.now()) / 400;
      g.globalAlpha = Math.max(0, Math.min(1, a));
      g.font = '700 22px Rajdhani, sans-serif'; g.textAlign = 'left';
      g.fillStyle = st.flash.color; g.fillText(st.flash.text, hitX + 12, top - 14);
      g.globalAlpha = 1;
    }
    g.textAlign = 'left';
  }
}

// Small fretboard showing where the current notes go (and the next ones, faintly).
export function drawFretboard(canvas, song, cur, next) {
  const r = canvas.getBoundingClientRect();
  const dpr = Math.min(2, window.devicePixelRatio || 1);
  canvas.width = Math.round(r.width * dpr); canvas.height = Math.round(r.height * dpr);
  const g = canvas.getContext('2d'); g.setTransform(dpr, 0, 0, dpr, 0, 0);
  const w = r.width, h = r.height, n = song.nStrings;
  g.fillStyle = '#05050a'; g.fillRect(0, 0, w, h);
  const frets = [cur, next].flatMap((e) => (e ? e.notes.map((x) => x.f) : []));
  const maxF = Math.max(5, ...frets);
  let first = 1, last = Math.max(5, maxF);
  if (maxF > 7) { first = Math.max(1, Math.min(...frets.filter((f) => f > 0), maxF) - 1); last = first + 5; if (maxF > last) last = maxF; }
  const left = 34, right = w - 10, top = 10, bottom = h - 18;
  const span = last - first + 1, fw = (right - left) / span, sh = (bottom - top) / (n - 1);
  // nut / frets
  g.strokeStyle = '#2a3560'; g.lineWidth = 1;
  for (let k = 0; k <= span; k++) {
    const x = left + k * fw;
    g.lineWidth = k === 0 && first === 1 ? 4 : 1; g.strokeStyle = k === 0 && first === 1 ? '#8a96b8' : '#2a3560';
    g.beginPath(); g.moveTo(x, top); g.lineTo(x, bottom); g.stroke();
  }
  g.fillStyle = '#5a6a8a'; g.font = '600 10px "JetBrains Mono", monospace'; g.textAlign = 'center'; g.textBaseline = 'middle';
  for (let k = 0; k < span; k++) { const f = first + k; if ([3, 5, 7, 9, 12, 15, 17, 19, 21].includes(f) || k === 0) g.fillText(String(f), left + (k + 0.5) * fw, h - 7); }
  for (let s = 0; s < n; s++) {
    g.strokeStyle = STRING_COLORS[s] + '88'; g.lineWidth = 1 + s * 0.3;
    g.beginPath(); g.moveTo(left, top + s * sh); g.lineTo(right, top + s * sh); g.stroke();
  }
  const dot = (e, faint) => {
    if (!e) return;
    for (const nt of e.notes) {
      const yy = top + nt.s * sh;
      const xx = nt.f === 0 ? left - 16 : left + (nt.f - first + 0.5) * fw;
      g.globalAlpha = faint ? 0.3 : 1;
      g.beginPath(); g.arc(xx, yy, Math.min(10, sh * 0.48), 0, Math.PI * 2);
      if (nt.f === 0) { g.strokeStyle = STRING_COLORS[nt.s]; g.lineWidth = 2; g.stroke(); }
      else { g.fillStyle = STRING_COLORS[nt.s]; g.fill(); }
      if (!faint) { g.fillStyle = nt.f === 0 ? STRING_COLORS[nt.s] : '#05050a'; g.font = '700 10px "JetBrains Mono", monospace'; g.fillText(nt.dead ? 'x' : String(nt.f), xx, yy + 0.5); }
      g.globalAlpha = 1;
    }
  };
  if (next && next !== cur) dot(next, true);
  dot(cur, false);
}
