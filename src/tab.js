// Tab parsers -> one timeline model the player understands.
//
// Song model:
// { title, artist, source, tuning: [midi per string, top line first], bpm,
//   measures: [{ t, beats, bpm, sig }], events: [{ t, dur, m, notes: [{ s, f, midi, dead, slide }], pm }],
//   length, timed }
// `t` and `dur` are seconds at 100% speed. `timed` is false when rhythm is guessed (ASCII tab).

const STD = { 6: [64, 59, 55, 50, 45, 40], 7: [64, 59, 55, 50, 45, 40, 35], 4: [43, 38, 33, 28], 5: [43, 38, 33, 28, 23] };
const PC = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

// ---------- Songsterr track JSON ----------
export function isSongsterrTrack(o) { return o && Array.isArray(o.measures) && Array.isArray(o.tuning); }

function tupletFactor(t) { if (!t || t < 2) return 1; return Math.pow(2, Math.floor(Math.log2(t))) / t; }

export function fromSongsterr(track, meta = {}) {
  const tuning = track.tuning.slice();
  const tempos = new Map();
  for (const a of track.automations?.tempo || []) if (!tempos.has(a.measure)) tempos.set(a.measure, a.bpm);
  let bpm = tempos.get(0) || 120, sig = [4, 4], t = 0;
  const measures = [], events = [];
  const lastOnString = new Map(); // string -> event, for ties
  track.measures.forEach((ms, mi) => {
    if (ms.signature) sig = ms.signature;
    if (tempos.has(mi)) bpm = tempos.get(mi);
    const secPerWhole = (60 / bpm) * 4;
    let mWhole = sig[0] / sig[1];
    const measure = { t, beats: mWhole * 4, bpm, sig: sig.slice() };
    measures.push(measure);
    const byPos = new Map();
    for (const v of ms.voices || []) {
      let pos = 0;
      for (const b of v.beats || []) {
        let d = (b.duration?.[0] ?? 1) / (b.duration?.[1] ?? 4);
        if (b.dots === 1) d *= 1.5; else if (b.dots === 2) d *= 1.75;
        d *= tupletFactor(b.tuplet);
        const dur = d * secPerWhole;
        if (!b.rest) {
          const key = Math.round(pos * 1e6);
          const ev = byPos.get(key) || { t: t + pos * secPerWhole, dur, m: mi, notes: [], pm: false };
          ev.dur = Math.max(ev.dur, dur);
          if (b.palmMute) ev.pm = true;
          for (const n of b.notes || []) {
            if (n.rest || n.fret == null) continue;
            if (n.tie) { const prev = lastOnString.get(n.string); if (prev) prev.tail = Math.max(prev.tail || prev.dur, ev.t + dur - prev.t); continue; }
            ev.notes.push({ s: n.string, f: n.fret, midi: tuning[n.string] + n.fret, dead: !!n.dead, slide: n.slide || null });
          }
          byPos.set(key, ev);
        }
        pos += d;
      }
      mWhole = Math.max(mWhole, pos); // some tabs overfill a bar; stretch it rather than overlap
    }
    measure.beats = mWhole * 4;
    const mLen = mWhole * secPerWhole;
    for (const ev of [...byPos.values()].sort((a, b) => a.t - b.t)) {
      if (!ev.notes.length) continue;
      ev.notes.sort((a, b) => a.s - b.s);
      for (const n of ev.notes) lastOnString.set(n.s, ev);
      events.push(ev);
    }
    t += mLen;
  });
  return finish({ title: meta.title || track.name || 'Untitled', artist: meta.artist || '', source: meta.source || 'songsterr', track: meta.track ?? (track.name || '').split('|')[0].trim(), tuning, bpm: tempos.get(0) || 120, measures, events, length: t, timed: true });
}

// ---------- plain-text ASCII tab ----------
const TAB_LINE = /^\s*([A-Ga-g][#b]?\d?)?\s*([|:\[]?)(.*[-–].*)$/;

function labelToMidi(label, i, std) {
  const base = std[i] ?? 40;
  if (!label) return base;
  const m = label.match(/^([A-Ga-g])([#b]?)/);
  let pc = PC[m[1].toUpperCase()] + (m[2] === '#' ? 1 : m[2] === 'b' ? -1 : 0);
  pc = (pc + 12) % 12;
  let best = base, bd = 99;
  for (let k = base - 7; k <= base + 7; k++) if ((((k % 12) + 12) % 12) === pc && Math.abs(k - base) < bd) { bd = Math.abs(k - base); best = k; }
  return best;
}

export function looksLikeAsciiTab(text) {
  return text.split(/\r?\n/).filter((l) => /[-–]{3,}/.test(l) && /\d/.test(l)).length >= 2;
}

export function fromAscii(text, meta = {}) {
  const lines = text.replace(/\t/g, '    ').split(/\r?\n/);
  const blocks = [];
  let cur = [];
  const flush = () => { if (cur.length >= 4) blocks.push(cur); cur = []; };
  for (const l of lines) {
    const isTab = (l.match(/[-–]/g) || []).length >= 3 && (l.match(/[-–]/g) || []).length >= l.trim().length * 0.4 && TAB_LINE.test(l);
    if (isTab) cur.push(l); else flush();
  }
  flush();
  if (!blocks.length) throw new Error('No tab staff lines found. Paste lines like  e|---0---3---|');
  const nStr = blocks[0].length;
  const std = STD[nStr] || STD[6];
  const tuning = blocks[0].map((l, i) => labelToMidi(l.match(TAB_LINE)?.[1], i, std));
  const bpm = meta.bpm || 90;
  const secPerCol = (60 / bpm) / 4; // guess: one character = one 16th note
  const events = [], measures = [];
  let colBase = 0;
  for (const blk of blocks) {
    const rows = blk.slice(0, nStr).map((l) => {
      const m = l.match(TAB_LINE);
      return m[3].replace(/–/g, '-');
    });
    const width = Math.max(...rows.map((r) => r.length));
    // measures from bar lines on the first row
    measures.push({ t: colBase * secPerCol, beats: 4, bpm, sig: [4, 4] });
    for (let c = 0; c < width; c++) if (rows[0][c] === '|' && c > 0 && c < width - 1) measures.push({ t: (colBase + c) * secPerCol, beats: 4, bpm, sig: [4, 4] });
    const atCol = new Map();
    rows.forEach((row, s) => {
      for (let c = 0; c < row.length; c++) {
        const ch = row[c];
        if (/\d/.test(ch)) {
          let num = ch;
          if (/\d/.test(row[c + 1] || '') && +(ch + row[c + 1]) <= 24) { num += row[c + 1]; }
          const prevCh = row[c - 1] || '';
          const ev = atCol.get(c) || [];
          ev.push({ s, f: +num, midi: tuning[s] + +num, dead: false, slide: /[\/\\s]/.test(prevCh) ? 'legato' : null, legato: /[hp]/.test(prevCh) });
          atCol.set(c, ev);
          c += num.length - 1;
        } else if (/[xX]/.test(ch)) {
          const ev = atCol.get(c) || []; ev.push({ s, f: 0, midi: tuning[s], dead: true }); atCol.set(c, ev);
        }
      }
    });
    // merge notes within 1 column (chords written slightly misaligned, e.g. 10 vs 9)
    const cols = [...atCol.keys()].sort((a, b) => a - b);
    let last = null;
    for (const c of cols) {
      const notes = atCol.get(c);
      if (last && c === last.c + 1 && notes.every((n) => !last.notes.some((o) => o.s === n.s)) && last.wide) { last.notes.push(...notes); continue; }
      last = { c, notes, wide: notes.some((n) => n.f >= 10) };
      events.push({ t: (colBase + c) * secPerCol, dur: secPerCol * 2, m: measures.length - 1, notes, pm: false });
    }
    colBase += width + 4;
  }
  for (let i = 0; i < events.length - 1; i++) events[i].dur = Math.max(0.05, events[i + 1].t - events[i].t);
  for (const e of events) e.notes.sort((a, b) => a.s - b.s);
  return finish({ title: meta.title || 'Pasted tab', artist: meta.artist || '', source: 'ascii', tuning, bpm, measures, events, length: colBase * secPerCol, timed: false });
}

function finish(song) {
  song.events.forEach((e, i) => { e.i = i; e.midis = [...new Set(e.notes.filter((n) => !n.dead).map((n) => n.midi))]; });
  song.nStrings = song.tuning.length;
  return song;
}

// Power-chord / chord label for display ("F#5", "E", "A5"...).
const NN = ['C', 'C#', 'D', 'D#', 'E', 'F', 'F#', 'G', 'G#', 'A', 'A#', 'B'];
export function chordLabel(midis) {
  if (midis.length < 2) return '';
  const low = Math.min(...midis);
  const ints = new Set(midis.map((m) => (m - low) % 12));
  const r = NN[low % 12];
  if (ints.size === 1) return r + ' oct';
  const has = (k) => ints.has(k);
  if (has(7) && !has(3) && !has(4) && ints.size <= 2) return r + '5';
  if (has(4) && has(7)) return r;
  if (has(3) && has(7)) return r + 'm';
  return '';
}

// Detect what was pasted / dropped / fetched and turn it into a song.
export function parseAny(text, meta = {}) {
  const t = text.trim();
  if (t.startsWith('{')) {
    const o = JSON.parse(t);
    if (isSongsterrTrack(o)) return { song: fromSongsterr(o, meta) };
    if (o.songId && Array.isArray(o.tracks)) return { meta: o };
    throw new Error('That JSON is not a Songsterr track.');
  }
  if (looksLikeAsciiTab(t)) return { song: fromAscii(t, meta) };
  throw new Error('Could not read that. Paste ASCII tab, a Songsterr link, or Songsterr JSON.');
}
