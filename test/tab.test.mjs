// node test/tab.test.mjs [songsterr-track.json] — parser checks.
import fs from 'fs';
import { fromAscii, fromSongsterr, parseAny, chordLabel } from '../src/tab.js';
let fail = 0; const check = (n, c) => { if (!c) { fail++; console.log('FAIL', n); } };
const ascii = `
e|-----------------|-----------------|
B|-----------------|-----------------|
G|-----------------|-----------------|
D|-------2---2-----|-------4---4-----|
A|---0---2---2-----|---2---4---4-----|
E|-0---0---0---0---|-2---2---2---2---|
`;
const a = fromAscii(ascii);
check('ascii tuning', a.tuning.join() === '64,59,55,50,45,40');
check('ascii events', a.events.length === 14);
check('ascii chord', a.events[3].midis.sort().join() === '47,52');
check('ascii measures', a.measures.length === 2);
const drop = fromAscii(`D|-0-2-3-|\nA|-------|\nD|-------|\nG|-------|\nB|-------|\ne|-------|`.split('\n').reverse().join('\n'));
check('drop D low', drop.tuning[5] === 38);
check('label F5', chordLabel([41, 48]) === 'F5');
check('parseAny ascii', parseAny(ascii).song.events.length === 14);
const file = process.argv[2];
if (file) {
  const s = fromSongsterr(JSON.parse(fs.readFileSync(file, 'utf8')), { title: 'test' });
  const chords = s.events.filter((e) => e.midis.length > 1).length;
  console.log({ events: s.events.length, chords, measures: s.measures.length, length: s.length.toFixed(1), bpm: s.bpm, first: s.events.slice(0, 4).map((e) => [e.t.toFixed(3), e.m, e.notes.map((n) => n.s + ':' + n.f).join(' '), chordLabel(e.midis)]) });
  const labels = {}; s.events.forEach((e) => { const l = chordLabel(e.midis) || (e.midis.length === 1 ? 'note' : '?'); labels[l] = (labels[l] || 0) + 1; });
  console.log(labels);
  check('monotonic', s.events.every((e, i) => i === 0 || e.t > s.events[i - 1].t));
  check('7/8 bar', Math.abs(s.measures[73].t - s.measures[72].t - 3.5 * 60 / 135) < 1e-6);
  check('no dup times', new Set(s.events.map((e) => e.t.toFixed(4))).size === s.events.length);
}
console.log(fail ? `${fail} failures` : 'all ok'); process.exit(fail ? 1 : 0);
