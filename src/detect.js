// Pure DSP helpers: FFT spectrum, YIN pitch, and "is this note sounding" salience.
// No DOM / Web Audio here so it can be unit-tested in Node.

export const midiToHz = (m) => 440 * Math.pow(2, (m - 69) / 12);
export const hzToMidi = (f) => 69 + 12 * Math.log2(f / 440);
const NAMES = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export const noteName = (m) => NAMES[((Math.round(m) % 12) + 12) % 12];
export const noteNameOct = (m) => noteName(m) + (Math.floor(Math.round(m) / 12) - 1);

function makeFFT(n) {
  const levels = Math.log2(n);
  const cos = new Float64Array(n / 2), sin = new Float64Array(n / 2);
  for (let i = 0; i < n / 2; i++) { cos[i] = Math.cos((2 * Math.PI * i) / n); sin[i] = Math.sin((2 * Math.PI * i) / n); }
  const rev = new Uint32Array(n);
  for (let i = 0; i < n; i++) { let r = 0; for (let b = 0; b < levels; b++) r |= ((i >> b) & 1) << (levels - 1 - b); rev[i] = r; }
  return (re, im) => {
    for (let i = 0; i < n; i++) { const j = rev[i]; if (j > i) { let t = re[i]; re[i] = re[j]; re[j] = t; t = im[i]; im[i] = im[j]; im[j] = t; } }
    for (let size = 2; size <= n; size <<= 1) {
      const half = size >> 1, step = n / size;
      for (let s = 0; s < n; s += size) {
        for (let j = s, k = 0; j < s + half; j++, k += step) {
          const tr = re[j + half] * cos[k] + im[j + half] * sin[k];
          const ti = -re[j + half] * sin[k] + im[j + half] * cos[k];
          re[j + half] = re[j] - tr; im[j + half] = im[j] - ti; re[j] += tr; im[j] += ti;
        }
      }
    }
  };
}

// Magnitude spectrum of the last `size` samples, Hann-windowed, zero-padded 2x.
export class Spectrum {
  constructor(sampleRate, size = 8192) {
    this.sr = sampleRate; this.size = size; this.n = size * 2;
    this.fft = makeFFT(this.n);
    this.re = new Float64Array(this.n); this.im = new Float64Array(this.n);
    this.win = new Float64Array(size);
    for (let i = 0; i < size; i++) this.win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / (size - 1));
    this.mag = new Float32Array(this.n / 2);
    this.binHz = this.sr / this.n;
    this.floor = 1e-9;
  }
  compute(samples) {
    const { re, im, win, size, n } = this;
    const off = samples.length - size;
    for (let i = 0; i < size; i++) re[i] = (samples[off + i] || 0) * win[i];
    re.fill(0, size); im.fill(0);
    this.fft(re, im);
    for (let i = 0; i < n / 2; i++) this.mag[i] = Math.hypot(re[i], im[i]);
    // noise floor: median magnitude 70-2000 Hz
    const a = Math.floor(70 / this.binHz), b = Math.floor(2000 / this.binHz);
    const slice = Array.from(this.mag.subarray(a, b)).sort((x, y) => x - y);
    this.floor = slice[slice.length >> 1] + 1e-9;
    return this.mag;
  }
  peakAt(hz, tolSemis = 0.3) {
    const lo = Math.max(1, Math.floor((hz * Math.pow(2, -tolSemis / 12)) / this.binHz));
    const hi = Math.min(this.mag.length - 1, Math.ceil((hz * Math.pow(2, tolSemis / 12)) / this.binHz));
    let m = 0;
    for (let i = lo; i <= hi; i++) if (this.mag[i] > m) m = this.mag[i];
    return m;
  }
}

const HW = [1, 1, 0.9, 0.7, 0.6, 0.5, 0.4, 0.3];

// How strongly a given MIDI note's harmonic series is present, in multiples of the noise floor.
// `minHz` drops harmonics too low to separate from a semitone neighbour.
export function salience(spec, midi, minHz = 0) {
  const f0 = midiToHz(midi);
  let s = 0, w = 0;
  for (let h = 1; h <= HW.length; h++) {
    const f = f0 * h;
    if (f > Math.min(5000, spec.sr * 0.45)) break;
    if (f < minHz) continue;
    s += HW[h - 1] * Math.min(spec.peakAt(f) / spec.floor, 200);
    w += HW[h - 1];
  }
  return w ? s / w : 0;
}

// Which of the first 6 harmonics of `midi` stand above `threshold` x noise floor.
export function harmonicsPresent(spec, midi, threshold) {
  const f0 = midiToHz(midi), out = [];
  for (let h = 1; h <= 6; h++) {
    const f = f0 * h;
    if (f > Math.min(5000, spec.sr * 0.45)) break;
    out.push(spec.peakAt(f, 0.25) / spec.floor > threshold);
  }
  return out;
}

// Is `midi` sounding? Needs the fundamental or 2nd harmonic plus a real harmonic
// series (so notes that merely share a few overtones do not count), and must beat
// its semitone neighbours (so a wrong fret does not count).
export function notePresent(spec, midi, threshold) {
  const hp = harmonicsPresent(spec, midi, threshold);
  const count = hp.filter(Boolean).length;
  const s = salience(spec, midi);
  if (!(hp[0] || hp[1]) || count < Math.min(3, hp.length)) return { ok: false, s };
  const sep = 190; // Hz: below this, semitone neighbours blur together in the window
  const me = salience(spec, midi, sep);
  const nb = Math.max(salience(spec, midi - 1, sep), salience(spec, midi + 1, sep));
  return { ok: me >= nb * 0.9, s };
}

// Fraction of expected notes heard. Chords pass with all-but-one for 3+ notes.
export function matchNotes(spec, midis, threshold) {
  let hit = 0;
  const per = midis.map((m) => { const r = notePresent(spec, m, threshold); if (r.ok) hit++; return r; });
  const need = midis.length >= 3 ? midis.length - 1 : midis.length;
  return { ok: hit >= need, hit, per };
}

// New energy since `pre` (a magnitude snapshot taken at the attack). Ringing leftovers
// from the previous chord cancel out, so only what was just struck remains.
export class DiffSpectrum {
  constructor(spec) { this.sr = spec.sr; this.binHz = spec.binHz; this.mag = new Float32Array(spec.mag.length); this.floor = 1e-9; }
  update(spec, pre) {
    for (let i = 0; i < this.mag.length; i++) this.mag[i] = Math.max(0, spec.mag[i] - pre[i]);
    this.floor = spec.floor;
    return this;
  }
}
DiffSpectrum.prototype.peakAt = Spectrum.prototype.peakAt;

export function rms(buf, n = 1024) {
  let s = 0; const off = buf.length - n;
  for (let i = off; i < buf.length; i++) s += buf[i] * buf[i];
  return Math.sqrt(s / n);
}

// YIN pitch detector (for the tuner). Returns { hz, clarity } or null.
export function yin(buf, sr, minHz = 60, maxHz = 1200, thresh = 0.12) {
  const n = buf.length;
  const tauMax = Math.min(Math.floor(sr / minHz), (n >> 1) - 1);
  const tauMin = Math.floor(sr / maxHz);
  const W = n - tauMax;
  const d = new Float32Array(tauMax + 1);
  for (let tau = 1; tau <= tauMax; tau++) {
    let s = 0;
    for (let i = 0; i < W; i++) { const x = buf[i] - buf[i + tau]; s += x * x; }
    d[tau] = s;
  }
  // cumulative mean normalised difference
  let run = 0; d[0] = 1;
  for (let tau = 1; tau <= tauMax; tau++) { run += d[tau]; d[tau] = run ? (d[tau] * tau) / run : 1; }
  let tau = -1;
  for (let t = tauMin; t <= tauMax; t++) {
    if (d[t] < thresh) { while (t + 1 <= tauMax && d[t + 1] < d[t]) t++; tau = t; break; }
  }
  if (tau < 0) return null;
  const a = d[tau - 1] ?? d[tau], b = d[tau], c = d[tau + 1] ?? d[tau];
  const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
  return { hz: sr / (tau + (Math.abs(shift) < 1 ? shift : 0)), clarity: 1 - b };
}
