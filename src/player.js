// Practice session engine.
//  wait   - the song stops at each note/chord until you play it (assisted)
//  play   - scrolls at tempo; each note is judged in a timing window
//  listen - the app plays the part for you; no judging
import { matchNotes, DiffSpectrum } from './detect.js';

const WINDOW = 0.2;    // +/- seconds (real time) to count a note in play mode
const PERFECT = 0.07;  // seconds

export class Session {
  constructor(song, input, synth, opts, hooks = {}) {
    this.song = song; this.input = input; this.synth = synth; this.hooks = hooks;
    this.o = Object.assign({ mode: 'wait', speed: 1, range: [0, song.measures.length - 1], loop: false, sensitivity: 6, latency: 0.06, metronome: false, sim: null }, opts);
    this.ctx = input.ctx;
    const [a, b] = this.o.range;
    this.rangeStart = song.measures[a]?.t ?? 0;
    this.rangeEnd = song.measures[b + 1]?.t ?? song.length;
    this.evs = song.events.filter((e) => e.m >= a && e.m <= b);
    this.judged = new Map();
    this.flash = null;
    this.stats = { hit: 0, miss: 0, perfect: 0, streak: 0, best: 0, total: this.evs.length, loops: 0 };
    this.running = false; this.ended = false;
    this.heard = [];
    this.reset();
  }
  get mode() { return this.o.mode; }
  reset() {
    this.k = 0; // index into this.evs of the current (first unjudged) event
    this.judged.clear();
    this.now = this.rangeStart - 1.2;
    this.pending = null; this.okFrames = 0; this.armed = false;
    this.lastHit = -1; this.ignoreUntil = 0; this.clicks = []; this.scheduledUpTo = -1e9; this.simAt = new Set();
  }
  get cur() { return this.evs[this.k]; }

  start() {
    this.running = true; this.ended = false;
    const c = this.ctx.currentTime;
    if (this.mode === 'wait') { this.lastFrame = c; this.arm(); return; }
    // count-in: one bar of clicks, then the music
    const m0 = this.song.measures[this.o.range[0]] || { beats: 4, bpm: this.song.bpm };
    const beatReal = 60 / m0.bpm / this.o.speed;
    const beats = Math.round(m0.beats) || 4;
    this.countInEnd = c + 0.15 + beats * beatReal;
    for (let i = 0; i < beats; i++) { const t = c + 0.15 + i * beatReal; this.synth.click(t, i === 0); this.clicks.push(t); }
    this.startCtx = this.countInEnd; this.startSong = this.now = this.rangeStart;
    this.now = this.rangeStart - (this.countInEnd - c) * this.o.speed;
  }
  pause() { this.running = false; this.synth.stopAll?.(); }
  resume() { this.reset(); this.start(); }

  // seconds of song time for a context time (play/listen)
  songAt(ctxTime) { return this.startSong + (ctxTime - this.startCtx) * this.o.speed; }

  judge(e, result, dt = 0) {
    if (this.judged.has(e.i)) return;
    this.judged.set(e.i, result);
    const s = this.stats;
    if (result === 'hit') {
      s.hit++; s.streak++; s.best = Math.max(s.best, s.streak);
      const perfect = Math.abs(dt) <= PERFECT;
      if (perfect) s.perfect++;
      this.flash = { text: this.mode === 'wait' ? 'NICE' : perfect ? 'PERFECT' : dt < 0 ? 'EARLY' : 'LATE', color: perfect || this.mode === 'wait' ? '#3dff8b' : '#d1f700', until: performance.now() + 450 };
    } else {
      s.miss++; s.streak = 0;
      this.flash = { text: 'MISS', color: '#ff2a6d', until: performance.now() + 450 };
    }
    while (this.k < this.evs.length && this.judged.has(this.evs[this.k].i)) this.k++;
    this.hooks.onJudge?.(e, result);
  }

  arm() {
    this.armed = true; this.armAt = this.ctx.currentTime; this.okFrames = 0;
    this.presentAtArm = null; this.sawAbsent = false;
    const e = this.cur;
    if (e && this.o.sim) this.o.sim.wait(e, this);
  }

  // Were exactly these notes just played? Checked on the energy added since the attack.
  struck(e, pre) {
    if (!matchNotes(this.input.spectrum, e.midis, this.o.sensitivity).ok) return false;
    this.diff ||= new DiffSpectrum(this.input.spectrum);
    return matchNotes(this.diff.update(this.input.spectrum, pre), e.midis, this.o.sensitivity * 0.6).ok;
  }

  hint() {
    const e = this.cur; if (!e) return;
    this.synth.play(e.notes.filter((n) => !n.dead).map((n) => n.midi), 0, 1.0, 0.45);
    this.ignoreUntil = this.ctx.currentTime + 1.1;
  }

  // Called every animation frame.
  tick() {
    const c = this.ctx.currentTime;
    const a = this.input.update();
    if (a.onset) this.heard.push(c);
    if (!this.running) return;
    if (this.mode === 'wait') this.tickWait(c, a); else this.tickTimed(c, a);
  }

  tickWait(c, a) {
    const dt = Math.min(0.1, c - this.lastFrame); this.lastFrame = c;
    const e = this.cur;
    if (!e) return this.finish();
    // glide toward the current note, then hold there
    const target = e.t;
    this.now = Math.min(target, this.now + dt * Math.max(this.o.speed, 0.5) * 1.0);
    if (target - this.now > 2.5) this.now = target - 2.5;
    if (c < this.ignoreUntil) return;
    const dead = e.midis.length === 0;
    const m = dead ? { ok: false } : matchNotes(this.input.spectrum, e.midis, this.o.sensitivity);
    if (this.presentAtArm === null) this.presentAtArm = m.ok;
    if (a.onset && !dead) { this.pre = this.input.spectrum.mag.slice(); this.preAt = a.onsetTime; }
    if (!m.ok) this.sawAbsent = true;
    this.okFrames = m.ok ? this.okFrames + 1 : 0;
    const freshOnset = this.input.lastOnset > this.armAt - 0.06 && this.input.lastOnset > this.lastHit + 0.06;
    const newlyPresent = !this.presentAtArm && this.sawAbsent;
    const struck = freshOnset && c - this.input.lastOnset < 0.4 && this.preAt === this.input.lastOnset && this.struck(e, this.pre);
    const hit = dead ? freshOnset && c - this.input.lastOnset < 0.3 : this.okFrames >= 2 && (struck || newlyPresent);
    if (hit) {
      this.lastHit = c;
      this.judge(e, 'hit');
      if (this.k >= this.evs.length) return this.finish();
      this.arm();
    }
  }

  tickTimed(c, a) {
    this.now = this.songAt(c);
    const sp = this.o.speed, W = WINDOW * sp;
    // metronome + listen-mode playback + sim, scheduled a little ahead
    this.schedule(c);
    if (this.mode === 'listen') {
      while (this.k < this.evs.length && this.evs[this.k].t <= this.now) { this.judged.set(this.evs[this.k].i, 'heard'); this.k++; }
    } else if (c >= this.countInEnd - 0.25) {
      const nearClick = a.onset && this.clicks.some((t) => Math.abs(a.onsetTime - t) < 0.045);
      if (a.onset && !nearClick) {
        const ts = this.songAt(a.onsetTime - this.o.latency);
        let best = null;
        for (let i = this.k; i < this.evs.length && this.evs[i].t < ts + W; i++) {
          const e = this.evs[i];
          if (this.judged.has(e.i) || Math.abs(e.t - ts) > W) continue;
          if (!best || Math.abs(e.t - ts) < Math.abs(best.t - ts)) best = e;
        }
        if (best) this.pending = { e: best, dt: (ts - best.t) / sp, deadline: c + 0.32, pre: this.input.spectrum.mag.slice() };
      }
      if (this.pending) {
        const { e, dt, deadline } = this.pending;
        const ok = e.midis.length === 0 || this.struck(e, this.pending.pre);
        if (ok) { this.judge(e, 'hit', dt); this.pending = null; }
        else if (c > deadline || this.judged.has(e.i)) { this.pending = null; }
      } else {
        // soft / legato notes with no clear attack: accept a clean match inside the window
        const e = this.cur;
        if (e && e.midis.length && Math.abs(e.t - this.songAt(c - this.o.latency)) < W * 0.7) {
          const ok = matchNotes(this.input.spectrum, e.midis, this.o.sensitivity).ok;
          this.okFrames = ok ? this.okFrames + 1 : 0;
          const prev = this.evs[this.k - 1];
          const sameAsPrev = prev && prev.midis.join() === e.midis.join();
          if (this.okFrames >= 3 && !sameAsPrev) this.judge(e, 'hit', (this.songAt(c - this.o.latency) - e.t) / sp);
        }
      }
      // anything that slid past the window is a miss
      while (this.k < this.evs.length && this.evs[this.k].t < this.songAt(c - this.o.latency) - W - 0.1 * sp) {
        const e = this.evs[this.k];
        if (this.pending?.e === e) break;
        this.judge(e, 'miss');
      }
    }
    if (this.now > this.rangeEnd + 0.3) this.finish();
  }

  schedule(c) {
    const ahead = c + 0.25;
    const songAhead = this.songAt(ahead);
    if (this.o.metronome || this.mode === 'listen') {
      // beat clicks (listen mode keeps them only when metronome is on)
      if (this.o.metronome) for (const [mi, m] of this.song.measures.entries()) {
        if (mi < this.o.range[0] || mi > this.o.range[1]) continue;
        const next = this.song.measures[mi + 1]?.t ?? this.song.length;
        const bs = (next - m.t) / m.beats;
        for (let b = 0; b < m.beats - 0.01; b++) {
          const st = m.t + b * bs;
          if (st > this.scheduledUpTo && st <= songAhead && st >= this.rangeStart) {
            const ct = this.startCtx + (st - this.startSong) / this.o.speed;
            this.synth.click(ct, b === 0); this.clicks.push(ct);
          }
        }
      }
    }
    if (this.mode === 'listen') {
      for (const e of this.evs) {
        if (e.t > this.scheduledUpTo && e.t <= songAhead) {
          const ct = this.startCtx + (e.t - this.startSong) / this.o.speed;
          this.synth.play(e.notes.filter((n) => !n.dead).map((n) => n.midi), ct, (e.tail || e.dur) / this.o.speed, e.pm ? 0.25 : 0.4);
        }
      }
    }
    if (this.o.sim && this.mode === 'play') this.o.sim.timed(this, songAhead);
    this.scheduledUpTo = Math.max(this.scheduledUpTo, songAhead);
    this.clicks = this.clicks.filter((t) => t > c - 1);
  }

  finish() {
    if (this.ended) return;
    if (this.o.loop && this.mode !== 'listen' && this.evs.length) {
      this.stats.loops++;
      this.reset(); this.start();
      this.hooks.onLoop?.();
      return;
    }
    this.running = false; this.ended = true;
    this.hooks.onEnd?.(this.stats);
  }

  view() {
    return { now: this.now, cur: this.mode === 'listen' ? -1 : this.cur?.i ?? -1, judged: this.judged, flash: this.flash, range: this.o.range };
  }
}

// Virtual guitar: plays the part into the input so the whole pipeline can be tried
// (and tested) without a real guitar. `accuracy` = chance each note is played right.
export class SimGuitar {
  constructor(synth, ctx, accuracy = 0.9) { this.synth = synth; this.ctx = ctx; this.accuracy = accuracy; this.timer = null; }
  notesFor(e) {
    const right = Math.random() < this.accuracy;
    return e.notes.filter((n) => !n.dead).map((n) => n.midi + (right ? 0 : 1));
  }
  wait(e, session) {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      if (!session.running || session.cur !== e) return;
      this.synth.play(e.midis.length ? this.notesFor(e) : [session.song.tuning[0]], 0, 0.5, 0.5);
      // a wrong attempt: try again shortly after
      setTimeout(() => { if (session.running && session.cur === e) this.wait(e, session); }, 700);
    }, 350);
  }
  timed(session, songAhead) {
    for (const e of session.evs) {
      if (e.t > session.scheduledUpTo && e.t <= songAhead && !session.simAt.has(e.i)) {
        session.simAt.add(e.i);
        const ct = session.startCtx + (e.t - session.startSong) / session.o.speed + session.o.latency + (Math.random() - 0.5) * 0.05;
        this.synth.play(e.midis.length ? this.notesFor(e) : [session.song.tuning[0]], ct, Math.min(0.5, e.dur / session.o.speed), 0.5);
      }
    }
  }
}
