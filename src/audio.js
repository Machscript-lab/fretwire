// Microphone / instrument input, analysed every animation frame.
import { Spectrum, rms } from './detect.js';

let ctx = null;
export function audioCtx() {
  if (!ctx) ctx = new (window.AudioContext || window.webkitAudioContext)({ latencyHint: 'interactive' });
  if (ctx.state === 'suspended') ctx.resume();
  return ctx;
}

export async function listInputs() {
  try { return (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === 'audioinput'); } catch { return []; }
}

export class Input {
  constructor() {
    this.ctx = audioCtx();
    this.analyser = this.ctx.createAnalyser();
    this.analyser.fftSize = 8192;
    this.analyser.smoothingTimeConstant = 0;
    this.buf = new Float32Array(this.analyser.fftSize);
    this.spec = new Spectrum(this.ctx.sampleRate, 8192);
    this.stream = null; this.src = null; this.kind = 'none';
    this.level = 0;
    this.lastOnset = -1;
  }
  async useMic(deviceId) {
    this.stop();
    const audio = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };
    if (deviceId) audio.deviceId = { exact: deviceId };
    this.stream = await navigator.mediaDevices.getUserMedia({ audio });
    this.src = this.ctx.createMediaStreamSource(this.stream);
    this.src.connect(this.analyser);
    this.kind = 'mic';
    this.label = this.stream.getAudioTracks()[0]?.label || 'Microphone';
  }
  // Virtual guitar: feed a node (the synth) straight into the analyser.
  useNode(node) {
    this.stop();
    this.src = node; node.connect(this.analyser);
    this.kind = 'sim'; this.label = 'Virtual guitar';
  }
  stop() {
    try { this.src?.disconnect(this.analyser); } catch {}
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null; this.src = null; this.kind = 'none';
  }
  // Call once per frame. Returns { level, onset, onsetTime } and leaves the spectrum ready.
  update() {
    this.analyser.getFloatTimeDomainData(this.buf);
    const now = this.ctx.currentTime;
    const r = rms(this.buf, 512);
    this.level = r;
    const on = this.detectOnset(now);
    this.spec.compute(this.buf);
    return { level: r, onset: on != null, onsetTime: on, time: now };
  }
  // Pick attacks are broadband clicks: look for a jump in high-passed (first difference)
  // energy, hop by hop, across all samples that arrived since the last frame. This still
  // fires on a re-strum of a chord that is already ringing loudly.
  detectOnset(now) {
    const buf = this.buf, N = buf.length, sr = this.ctx.sampleRate, HOP = 256;
    const fresh = this.prevTime == null ? 0 : Math.min(N - 8 * HOP, Math.round((now - this.prevTime) * sr));
    this.prevTime = now;
    if (fresh <= 0) return null;
    const firstHop = Math.floor((N - fresh) / HOP) - 1;
    const E = [];
    for (let j = Math.max(0, firstHop - 8); j < N / HOP; j++) {
      let s = 0;
      for (let i = Math.max(1, j * HOP), e = (j + 1) * HOP; i < e; i++) { const d = buf[i] - buf[i - 1]; s += d * d; }
      E[j] = s / HOP;
    }
    // slow noise-floor tracker
    const quiet = Math.min(...E.filter((x) => x != null));
    this.noise = this.noise == null ? quiet : Math.min(this.noise * 1.01 + 1e-12, Math.max(quiet, 1e-10));
    let found = null;
    for (let j = Math.max(firstHop, 6); j < N / HOP; j++) {
      const ref = Math.min(E[j - 2], E[j - 3], E[j - 4], E[j - 5]);
      const t = now - (N - (j + 1) * HOP) / sr;
      if (E[j] > ref * 3 && E[j] > this.noise * 12 && E[j] > 2e-7 && E[j] >= E[j - 1] && t - this.lastOnset > 0.06) {
        this.lastOnset = t; found = t;
      }
    }
    return found;
  }
  get spectrum() { return this.spec; }
  get samples() { return this.buf; }
}
