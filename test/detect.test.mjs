// node test/detect.test.mjs — checks note/chord detection on synthesized plucks.
import { Spectrum, matchNotes, salience, yin, midiToHz } from '../src/detect.js';
import { pluck } from '../src/synth.js';
const sr = 48000, spec = new Spectrum(sr, 8192);
let seed = 7; const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647 - 0.5; };
function mix(midis, at = 0.12, noiseAmp = 0.01) {
  const buf = new Float32Array(8192 + Math.floor(sr * at));
  midis.forEach((m, k) => { const p = pluck(m, sr, 1, { seed: m + k }); for (let i = 0; i < buf.length && i < p.length; i++) buf[i] += p[i] * 0.4; });
  for (let i = 0; i < buf.length; i++) buf[i] += noise() * noiseAmp;
  return buf.subarray(buf.length - 8192);
}
let pass = 0, fail = 0;
const check = (name, cond) => { cond ? pass++ : (fail++, console.log('FAIL', name)); };
const T = 6;
const tuning = [64, 59, 55, 50, 45, 40];
// every single note frets 0-12 on every string: correct note detected; neighbour fret rejected
for (const open of tuning) for (let f = 0; f <= 12; f++) {
  const m = open + f; spec.compute(mix([m]));
  check(`single ${m}`, matchNotes(spec, [m], T).ok);
  check(`neighbour+1 ${m}`, !matchNotes(spec, [m + 1], T).ok);
  check(`neighbour-1 ${m}`, !matchNotes(spec, [m - 1], T).ok);
  check(`far +5 ${m}`, !matchNotes(spec, [m + 5], T).ok);
}
// power chords root on low E / A strings
for (const root of [40, 41, 42, 43, 45, 46, 47, 48, 50]) {
  spec.compute(mix([root, root + 7]));
  check(`pc ${root}`, matchNotes(spec, [root, root + 7], T).ok);
  check(`pc wrong ${root}`, !matchNotes(spec, [root + 2, root + 9], T).ok);
  check(`pc semitone off ${root}`, !matchNotes(spec, [root + 1, root + 8], T).ok);
}
// silence / noise
spec.compute(mix([], 0.1, 0.02)); check('silence', !matchNotes(spec, [40], T).ok && !matchNotes(spec, [64], T).ok);
// tuner
for (const m of tuning) { const r = yin(mix([m]).slice(-4096), sr); check(`yin ${m} ${r && r.hz.toFixed(1)}`, r && Math.abs(12 * Math.log2(r.hz / midiToHz(m))) < 0.2); }
// phone-mic-ish: 2nd-order high-pass at 160 Hz (kills low fundamentals) + more noise
function hp(buf, fc = 160) {
  const out = new Float32Array(buf); const rc = 1 / (2 * Math.PI * fc), dt = 1 / sr, a = rc / (rc + dt);
  for (let pass2 = 0; pass2 < 2; pass2++) { let py = 0, px = out[0]; for (let i = 1; i < out.length; i++) { const x = out[i]; py = a * (py + x - px); px = x; out[i] = py; } }
  return out;
}
for (const open of tuning) for (let f = 0; f <= 7; f++) {
  const m = open + f; spec.compute(hp(mix([m], 0.12, 0.02)));
  check(`hp single ${m}`, matchNotes(spec, [m], T).ok);
  check(`hp neighbour ${m}`, !matchNotes(spec, [m + 1], T).ok && !matchNotes(spec, [m - 1], T).ok);
}
for (const root of [40, 42, 45, 47, 50]) { spec.compute(hp(mix([root, root + 7, root + 12], 0.12, 0.02))); check(`hp pc3 ${root}`, matchNotes(spec, [root, root + 7, root + 12], T).ok); }
console.log(`pass ${pass} fail ${fail}`);
process.exit(fail ? 1 : 0);
