// Plucked-string synth (Karplus-Strong) + metronome click.
import { midiToHz } from './detect.js';

// Pure: render one plucked note into a Float32Array (used by the app and by tests).
export function pluck(midi, sr, seconds = 1.6, { damp = 0.996, bright = 0.5, seed = 1 } = {}) {
  const out = new Float32Array(Math.floor(sr * seconds));
  const period = sr / midiToHz(midi);
  const N = Math.max(2, Math.floor(period));
  const frac = period - N;
  const line = new Float32Array(N + 1);
  let r = seed * 9301 + 49297;
  for (let i = 0; i <= N; i++) { r = (r * 9301 + 49297) % 233280; line[i] = (r / 233280) * 2 - 1; }
  // soften the initial burst (pick brightness)
  for (let k = 0; k < 2; k++) for (let i = 1; i <= N; i++) line[i] = bright * line[i] + (1 - bright) * line[i - 1];
  let idx = 0, prev = 0;
  for (let i = 0; i < out.length; i++) {
    const a = line[idx], b = line[(idx + 1) % (N + 1)];
    const v = a * (1 - frac) + b * frac;
    const y = damp * 0.5 * (v + prev);
    prev = v;
    line[idx] = y;
    out[i] = a;
    idx = (idx + 1) % (N + 1);
  }
  const fade = Math.min(out.length, Math.floor(sr * 0.02));
  for (let i = 0; i < fade; i++) out[out.length - 1 - i] *= i / fade;
  return out;
}

export class Synth {
  constructor(ctx, dest) {
    this.ctx = ctx; this.cache = new Map();
    this.out = ctx.createGain(); this.out.gain.value = 0.5;
    this.out.connect(dest || ctx.destination);
  }
  buffer(midi) {
    let b = this.cache.get(midi);
    if (!b) {
      const data = pluck(midi, this.ctx.sampleRate, 1.8, { seed: midi });
      b = this.ctx.createBuffer(1, data.length, this.ctx.sampleRate);
      b.copyToChannel(data, 0);
      this.cache.set(midi, b);
    }
    return b;
  }
  // Play notes at AudioContext time `when`; returns the sources so they can be stopped.
  play(midis, when = 0, dur = 1.2, gain = 0.35) {
    const t = Math.max(when, this.ctx.currentTime);
    return midis.map((m, i) => {
      const s = this.ctx.createBufferSource(); s.buffer = this.buffer(m);
      const g = this.ctx.createGain();
      g.gain.setValueAtTime(gain / Math.sqrt(midis.length), t + i * 0.006);
      g.gain.setTargetAtTime(0, t + Math.max(0.08, dur), 0.05);
      s.connect(g).connect(this.out);
      s.start(t + i * 0.006); s.stop(t + Math.max(0.08, dur) + 0.4);
      return s;
    });
  }
  click(when = 0, accent = false) {
    const t = Math.max(when, this.ctx.currentTime);
    const o = this.ctx.createOscillator(), g = this.ctx.createGain();
    o.frequency.value = accent ? 1760 : 1320;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(accent ? 0.5 : 0.3, t + 0.002);
    g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
    o.connect(g).connect(this.out); o.start(t); o.stop(t + 0.06);
  }
}
