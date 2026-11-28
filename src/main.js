import { audioCtx, Input, listInputs } from './audio.js';
import { Synth } from './synth.js';
import { yin, hzToMidi, noteNameOct, noteName, matchNotes } from './detect.js';
import { parseAny, chordLabel } from './tab.js';
import { Highway, drawFretboard } from './highway.js';
import { Session, SimGuitar } from './player.js';
import { settings, saveSettings, listSongs, getSong, addSong, removeSong, updateSong } from './store.js';
import { songIdFromUrl, fetchMeta, fetchTrack, guitarTracks, defaultTrack, songFromTrack, META_URL, TRACK_URL } from './songsterr.js';
import { DEMO_TAB } from './demo.js';

const $ = (s, el = document) => el.querySelector(s);
const app = $('#app');
const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
let stopScreen = () => {};

// ---------- audio plumbing ----------
let input = null, synth = null, simBus = null, simSynth = null;
function audio() {
  const ctx = audioCtx();
  if (!input) {
    input = new Input();
    synth = new Synth(ctx);
    simBus = ctx.createGain();
    simSynth = new Synth(ctx, simBus);
    const monitor = ctx.createGain(); monitor.gain.value = 0.6; simBus.connect(monitor).connect(ctx.destination);
  }
  return { ctx, input, synth };
}
async function ensureInput() {
  audio();
  if (settings.sim) { if (input.kind !== 'sim') input.useNode(simBus); return true; }
  if (input.kind === 'mic') return true;
  try { await input.useMic(settings.inputId); return true; }
  catch (e) {
    if (settings.inputId) { settings.inputId = ''; saveSettings(); try { await input.useMic(''); return true; } catch {} }
    alert('Microphone blocked. Allow mic access for this site in your browser settings, then try again.\n\n(' + e.message + ')');
    return false;
  }
}

// ---------- router ----------
function go(hash) { location.hash = hash; }
window.addEventListener('hashchange', route);
function route() {
  stopScreen(); stopScreen = () => {};
  const h = location.hash.slice(1);
  const [name, arg] = h.split('/');
  if (name === 'play' && arg) return playScreen(arg);
  if (name === 'tuner') return tunerScreen();
  if (name === 'add') return importScreen();
  if (name === 'settings') return settingsScreen();
  homeScreen();
}

// ---------- home / launcher ----------
function homeScreen() {
  let songs = listSongs();
  if (!songs.length) { const d = parseAny(DEMO_TAB, { title: 'Warm-up riff', artist: 'FRETWIRE demo' }).song; addSong(d); songs = listSongs(); }
  const last = songs.find((s) => s.id === settings.lastSong) || songs[0];
  app.innerHTML = `
  <header class="top"><h1 class="logo">FRETWIRE</h1><a class="icon-btn" href="#settings" aria-label="Settings">⚙</a></header>
  <main class="home">
    <a class="jack" href="#play/${last.id}">
      <span class="jack-k">PLAY TAB</span>
      <span class="jack-t">${esc(last.title)}</span>
      <span class="jack-s">${esc([last.artist, last.track].filter(Boolean).join(' · '))}${last.best != null ? ` · best ${last.best}%` : ''}</span>
    </a>
    <div class="row2">
      <a class="tile" href="#tuner"><b>♪ TUNER</b><span>tune up first</span></a>
      <a class="tile" href="#add"><b>＋ ADD TAB</b><span>Songsterr link or paste tab</span></a>
    </div>
    <h2 class="sec">LIBRARY</h2>
    <ul class="lib">
      ${songs.map((s) => `
        <li><a href="#play/${s.id}"><b>${esc(s.title)}</b><span>${esc([s.artist, s.track].filter(Boolean).join(' · '))}</span></a>
        <em>${s.best != null ? s.best + '%' : ''}</em>
        <button class="x" data-del="${s.id}" aria-label="Remove ${esc(s.title)}">✕</button></li>`).join('')}
    </ul>
    <p class="foot">INPUT: <b>${settings.sim ? 'VIRTUAL GUITAR' : input?.kind === 'mic' ? esc(input.label) : 'MICROPHONE'}</b> · <a href="#settings">change</a></p>
  </main>`;
  app.querySelectorAll('[data-del]').forEach((b) => b.onclick = () => {
    const s = getSong(b.dataset.del);
    if (confirm(`Remove "${s.title}" from this device?`)) { removeSong(s.id); homeScreen(); }
  });
}

// ---------- import ----------
function importScreen() {
  app.innerHTML = `
  <header class="top"><a class="back" href="#">‹ BACK</a><h1 class="title">ADD TAB</h1></header>
  <main class="imp">
    <label class="lbl" for="src">Songsterr link, ASCII tab, or Songsterr JSON</label>
    <textarea id="src" spellcheck="false" placeholder="https://www.songsterr.com/a/wsa/...-tab-s1234567

or paste tab:
e|-----0-----|
B|---1---1---|
G|-2-------2-|
..."></textarea>
    <div class="btns">
      <button class="btn pri" id="load">LOAD</button>
      <label class="btn">OPEN FILE<input type="file" id="file" accept=".json,.txt,.tab,text/plain,application/json" hidden></label>
    </div>
    <div id="out"></div>
  </main>`;
  const out = $('#out');
  let meta = null;
  const fail = (msg) => { out.innerHTML = `<p class="err">${msg}</p>`; };
  const saved = (song) => {
    const entry = addSong(song);
    settings.lastSong = entry.id; saveSettings();
    go('play/' + entry.id);
  };
  const showTracks = (m) => {
    meta = m;
    const tracks = guitarTracks(m), def = defaultTrack(m);
    out.innerHTML = `<p class="ok">${esc(m.artist)} — <b>${esc(m.title)}</b></p>
      <label class="lbl">Which part?</label>
      <ul class="tracks">${tracks.map((t) => `<li><button data-idx="${t.idx}" class="${t.idx === def?.idx ? 'sel' : ''}"><b>${esc(t.name.split('|')[0])}</b><span>${esc(t.instrument)}${t.tuning.length !== 6 ? ` · ${t.tuning.length} strings` : ''}</span></button></li>`).join('')}</ul>`;
    out.querySelectorAll('[data-idx]').forEach((b) => b.onclick = () => loadTrack(+b.dataset.idx));
  };
  const loadTrack = async (idx) => {
    out.insertAdjacentHTML('beforeend', '<p class="dim">Loading track…</p>');
    try { saved(await fetchTrack(meta, idx)); }
    catch (e) {
      fail(`Songsterr would not hand the track to this app directly. Open this link, select all, copy, and paste it into the box above, then press LOAD:<br><a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.url)}</a>`);
      out.dataset.pendingMeta = '1';
    }
  };
  const handle = async (text) => {
    text = text.trim(); if (!text) return;
    const id = songIdFromUrl(text);
    if (id && !text.startsWith('{')) {
      out.innerHTML = '<p class="dim">Looking up the song on Songsterr…</p>';
      try { showTracks(await fetchMeta(id)); }
      catch (e) {
        fail(`Songsterr blocked the direct lookup. Two-step fallback:<br>1. Open <a href="${esc(e.url)}" target="_blank" rel="noopener">${esc(e.url)}</a>, select all, copy, paste it above, press LOAD.<br>2. Pick the guitar part.`);
      }
      return;
    }
    try {
      const r = parseAny(text);
      if (r.meta) return showTracks(r.meta);
      if (r.song.source === 'songsterr' && meta) Object.assign(r.song, songFromTrack(meta, JSON.parse(text)));
      if (r.song.source === 'ascii') { const name = prompt('Name this tab:', 'Pasted tab'); if (name) r.song.title = name; }
      saved(r.song);
    } catch (e) { fail(esc(e.message)); }
  };
  $('#load').onclick = () => handle($('#src').value);
  $('#file').onchange = async (ev) => { const f = ev.target.files[0]; if (f) handle(await f.text()); };
}

// ---------- play ----------
function playScreen(id) {
  const entry = getSong(id);
  if (!entry) return go('');
  const song = entry.song;
  settings.lastSong = id; saveSettings();
  const nM = song.measures.length;
  const st = { mode: song.timed ? settings.mode : 'wait', speed: settings.speed, a: 0, b: nM - 1, loop: false };
  app.innerHTML = `
  <div class="play">
    <header class="ptop">
      <a class="back" href="#">‹</a>
      <div class="ptitle"><b>${esc(entry.title)}</b><span>${esc([entry.artist, entry.track].filter(Boolean).join(' · '))}</span></div>
      <div class="seg" id="mode">
        <button data-m="wait">WAIT</button><button data-m="play" ${song.timed ? '' : 'disabled title="This tab has no rhythm info"'}>PLAY</button><button data-m="listen">LISTEN</button>
      </div>
    </header>
    <div class="bar">
      <div class="ctl"><span>SPEED</span><button id="spdn">−</button><b id="sp"></b><button id="spup">+</button></div>
      <div class="ctl"><span>BARS</span><input id="ba" type="number" min="1" max="${nM}" value="1"><i>–</i><input id="bb" type="number" min="1" max="${nM}" value="${nM}"></div>
      <label class="chk"><input type="checkbox" id="loop"> LOOP</label>
      <label class="chk"><input type="checkbox" id="met" ${settings.metronome ? 'checked' : ''}> CLICK</label>
    </div>
    <canvas id="hw" class="hw"></canvas>
    <div class="under">
      <canvas id="fb" class="fb"></canvas>
      <div class="hud">
        <div class="stats"><div><b id="acc">–</b><span>ACCURACY</span></div><div><b id="streak">0</b><span>STREAK</span></div><div><b id="prog">0/0</b><span>NOTES</span></div></div>
        <div class="meter"><i id="lvl"></i></div>
        <p class="hear" id="hear">tap START, then play</p>
      </div>
    </div>
    <div class="actions">
      <button class="btn" id="restart">⟲ RESTART</button>
      <button class="btn pri big" id="go">START</button>
      <button class="btn" id="hint">♪ HINT</button>
    </div>
    <div class="modal" id="done" hidden></div>
  </div>`;
  const hw = new Highway($('#hw'));
  const fb = $('#fb');
  let sess = null, raf = 0, lastCur = null;
  const scrub = { now: song.measures[0].t - 1 };
  const label = { wait: 'WAIT: the tab stops on each note until you play it.', play: 'PLAY: scrolls at tempo after a 1-bar count-in. Play on the line.', listen: 'LISTEN: hear how it goes.' };

  const setMode = (m) => {
    st.mode = m; if (m !== 'listen') { settings.mode = m; saveSettings(); }
    app.querySelectorAll('#mode button').forEach((b) => b.classList.toggle('on', b.dataset.m === m));
    $('#hint').style.visibility = m === 'wait' ? 'visible' : 'hidden';
    $('#hear').textContent = label[m];
    stop();
  };
  const setSpeed = (v) => { st.speed = Math.round(Math.max(0.25, Math.min(1.5, v)) * 100) / 100; settings.speed = st.speed; saveSettings(); $('#sp').textContent = Math.round(st.speed * 100) + '%'; };
  const readRange = () => {
    let a = Math.max(1, Math.min(nM, +$('#ba').value || 1)), b = Math.max(1, Math.min(nM, +$('#bb').value || nM));
    if (b < a) [a, b] = [b, a];
    st.a = a - 1; st.b = b - 1;
    scrub.now = song.measures[st.a].t - 0.8;
  };
  const updHud = () => {
    const s = sess?.stats;
    const judged = s ? s.hit + s.miss : 0;
    $('#acc').textContent = s && judged ? Math.round((100 * s.hit) / judged) + '%' : '–';
    $('#streak').textContent = s ? s.streak : 0;
    $('#prog').textContent = s ? `${s.hit}/${s.total}` : `0/${song.events.filter((e) => e.m >= st.a && e.m <= st.b).length}`;
  };
  const stop = () => {
    if (sess) { sess.running = false; }
    sess = null; $('#go').textContent = 'START'; updHud();
  };
  const begin = async () => {
    if (!(await ensureInput())) return;
    readRange();
    const sim = settings.sim ? new SimGuitar(simSynth, input.ctx, +(new URLSearchParams(location.search).get('simacc') || 0.9)) : null;
    sess = new Session(song, input, synth, {
      mode: st.mode, speed: st.speed, range: [st.a, st.b], loop: $('#loop').checked,
      sensitivity: settings.sensitivity, latency: settings.sim ? 0.03 : settings.latency, metronome: $('#met').checked, sim,
    }, {
      onJudge: updHud,
      onLoop: updHud,
      onEnd: (s) => {
        $('#go').textContent = 'START';
        if (st.mode === 'listen' || !s.total) return;
        const judged = s.hit + s.miss, pct = judged ? Math.round((100 * s.hit) / judged) : 0;
        const full = st.a === 0 && st.b === nM - 1;
        const best = full && st.mode === 'play' && st.speed >= 1 ? Math.max(entry.best ?? 0, pct) : entry.best;
        if (best !== entry.best) { entry.best = best; updateSong(entry.id, { best }); }
        $('#done').hidden = false;
        $('#done').innerHTML = `<div class="card"><h2>${pct >= 90 ? 'NAILED IT' : pct >= 70 ? 'SOLID' : 'KEEP GOING'}</h2>
          <p class="big-n">${pct}%</p><p>${s.hit} of ${s.total} notes · best streak ${s.best}${st.mode === 'play' ? ` · ${s.perfect} perfect` : ''}</p>
          <p class="dim">${st.mode === 'wait' ? 'Try PLAY mode next, or slow it down and loop a hard section.' : pct < 70 ? 'Lower the speed or loop the bars you missed.' : 'Bump the speed up.'}</p>
          <div class="btns"><button class="btn" id="d-close">CLOSE</button><button class="btn pri" id="d-again">AGAIN</button></div></div>`;
        $('#d-close').onclick = () => { $('#done').hidden = true; };
        $('#d-again').onclick = () => { $('#done').hidden = true; begin(); };
      },
    });
    sess.start();
    $('#go').textContent = 'PAUSE';
    updHud();
  };
  $('#go').onclick = () => { if (sess?.running) stop(); else begin(); };
  $('#restart').onclick = () => { stop(); begin(); };
  $('#hint').onclick = async () => { if (!sess) { if (!(await ensureInput())) return; const e = song.events.find((x) => x.m >= st.a); if (e) synth.play(e.midis, 0, 1, 0.45); } else sess.hint(); };
  app.querySelectorAll('#mode button').forEach((b) => b.onclick = () => setMode(b.dataset.m));
  $("#spdn").onclick = () => setSpeed(st.speed - 0.05);
  $("#spup").onclick = () => setSpeed(st.speed + 0.05);
  $('#ba').onchange = $('#bb').onchange = () => { stop(); readRange(); updHud(); };
  $('#met').onchange = () => { settings.metronome = $('#met').checked; saveSettings(); };
  // drag the highway to scrub when stopped
  let drag = null;
  $('#hw').addEventListener('pointerdown', (e) => { if (!sess?.running) drag = { x: e.clientX, t: scrub.now }; });
  window.addEventListener('pointermove', (e) => { if (drag) scrub.now = Math.max(-1, Math.min(song.length, drag.t - (e.clientX - drag.x) / (hw.pps || 170))); });
  const up = () => {
    if (!drag) return; drag = null;
    const mi = song.measures.findIndex((m, i) => (song.measures[i + 1]?.t ?? song.length) > scrub.now + 0.5);
    if (mi >= 0) { $('#ba').value = mi + 1; if (+$('#bb').value < mi + 1) $('#bb').value = nM; readRange(); updHud(); }
  };
  window.addEventListener('pointerup', up);
  const onResize = () => hw.resize();
  window.addEventListener('resize', onResize);

  setMode(st.mode); setSpeed(st.speed); readRange(); updHud();
  const frame = () => {
    raf = requestAnimationFrame(frame);
    let view;
    if (sess) { sess.tick(); view = sess.view(); }
    else {
      if (input && input.kind !== 'none') input.update();
      view = { now: scrub.now, cur: -1, judged: new Map(), range: [st.a, st.b] };
    }
    hw.draw(song, view);
    const cur = sess ? sess.cur : song.events.find((e) => e.t >= view.now && e.m >= st.a);
    if (cur !== lastCur) {
      lastCur = cur;
      const nx = cur ? song.events[cur.i + 1] : null;
      drawFretboard(fb, song, cur, nx);
    }
    if (input && input.kind !== 'none') {
      $('#lvl').style.width = Math.min(100, Math.sqrt(input.level) * 220) + '%';
      if (sess?.running && st.mode !== 'listen' && cur) {
        const m = cur.midis.length ? matchNotes(input.spectrum, cur.midis, settings.sensitivity) : null;
        const lab = chordLabel(cur.midis) || cur.midis.map(noteNameOct).join(' ');
        $('#hear').innerHTML = m ? `next: <b>${esc(lab)}</b> · hearing ${m.per.map((p, i) => `<span class="${p.ok ? 'g' : 'r'}">${noteNameOct(cur.midis[i])}</span>`).join(' ')}` : 'next: muted strum';
      }
    }
  };
  frame();
  stopScreen = () => { cancelAnimationFrame(raf); stop(); window.removeEventListener('resize', onResize); window.removeEventListener('pointerup', up); };
}

// ---------- tuner ----------
const TUNINGS = {
  'Standard': [64, 59, 55, 50, 45, 40],
  'Drop D': [64, 59, 55, 50, 45, 38],
  'Eb standard': [63, 58, 54, 49, 44, 39],
  'D standard': [62, 57, 53, 48, 43, 38],
  'Bass': [43, 38, 33, 28],
};
function tunerScreen() {
  const songs = listSongs();
  const last = songs.find((s) => s.id === settings.lastSong);
  const options = { ...TUNINGS };
  let current = 'Standard';
  if (last && last.song.tuning.join() !== TUNINGS.Standard.join()) { options['This song'] = last.song.tuning; current = 'This song'; }
  app.innerHTML = `
  <header class="top"><a class="back" href="#">‹ BACK</a><h1 class="title">TUNER</h1></header>
  <main class="tuner">
    <select id="tn">${Object.keys(options).map((k) => `<option ${k === current ? 'selected' : ''}>${k}</option>`).join('')}</select>
    <div class="dial"><div class="scale"></div><i id="needle"></i><b id="note">–</b><span id="cents">play one string</span></div>
    <p id="hz" class="dim">&nbsp;</p>
    <div class="strings" id="strs"></div>
    <p class="dim small">Tap a string to hear its reference note.</p>
    <button class="btn pri" id="startmic">START MIC</button>
  </main>`;
  const renderStrings = () => {
    $('#strs').innerHTML = options[current].map((m, i) => `<button data-m="${m}" data-i="${i}">${noteName(m)}<small>${noteNameOct(m).slice(-1)}</small></button>`).reverse().join('');
    app.querySelectorAll('#strs button').forEach((b) => b.onclick = () => { audio(); synth.play([+b.dataset.m], 0, 2, 0.5); });
  };
  $('#tn').onchange = () => { current = $('#tn').value; renderStrings(); };
  renderStrings();
  let raf = 0, smooth = null, hold = 0;
  const loop = () => {
    raf = requestAnimationFrame(loop);
    input.update();
    const buf = input.samples.subarray(input.samples.length - 4096);
    const r = input.level > 0.004 ? yin(buf, input.ctx.sampleRate) : null;
    if (r && r.clarity > 0.85) {
      const midi = hzToMidi(r.hz);
      smooth = smooth == null || Math.abs(midi - smooth) > 0.5 ? midi : smooth * 0.8 + midi * 0.2;
      hold = performance.now();
      const tun = options[current];
      // big letters = the note you are actually playing; the string you are probably tuning is highlighted
      const near = Math.round(smooth);
      let target = tun[0];
      for (const m of tun) if (Math.abs(m - smooth) < Math.abs(target - smooth)) target = m;
      if (Math.abs(target - smooth) > 3) target = null;
      const cents = Math.round((smooth - near) * 100);
      const inTune = near === target && Math.abs(cents) <= 5;
      $('#note').textContent = noteNameOct(near);
      $('#cents').textContent = target != null && near !== target
        ? `tune ${target > smooth ? 'up' : 'down'} to ${noteNameOct(target)}`
        : inTune ? 'IN TUNE' : cents > 0 ? `${cents}¢ sharp · tune down` : `${-cents}¢ flat · tune up`;
      $('#needle').style.transform = `rotate(${Math.max(-50, Math.min(50, cents)) * 0.9}deg)`;
      app.querySelector('.dial').classList.toggle('good', inTune);
      $('#hz').textContent = r.hz.toFixed(1) + ' Hz';
      app.querySelectorAll('#strs button').forEach((b) => b.classList.toggle('on', +b.dataset.m === target));
    } else if (performance.now() - hold > 1200) {
      app.querySelector('.dial').classList.remove('good');
      $('#cents').textContent = 'play one string';
    }
  };
  const start = async () => { if (await ensureInput()) { $('#startmic').hidden = true; cancelAnimationFrame(raf); loop(); } };
  $('#startmic').onclick = start;
  if (input && input.kind !== 'none') start();
  stopScreen = () => cancelAnimationFrame(raf);
}

// ---------- settings ----------
async function settingsScreen() {
  app.innerHTML = `
  <header class="top"><a class="back" href="#">‹ BACK</a><h1 class="title">SETTINGS</h1></header>
  <main class="settings">
    <label class="lbl">Input</label>
    <select id="dev"><option value="">Default microphone</option></select>
    <button class="btn" id="perm">ALLOW MIC / REFRESH LIST</button>
    <div class="meter"><i id="lvl"></i></div>
    <p class="dim small">Play a note: the bar should jump. Turn off any noise-cancelling headset mic.</p>
    <label class="lbl">Note detection strictness <b id="sv"></b></label>
    <input type="range" id="sens" min="3" max="16" step="1" value="${settings.sensitivity}">
    <p class="dim small">Lower = easier to trigger (quiet guitar / far from the mic). Higher = ignores more noise.</p>
    <label class="lbl">Input delay compensation <b id="lv"></b></label>
    <input type="range" id="lat" min="0" max="0.3" step="0.01" value="${settings.latency}">
    <p class="dim small">If PLAY mode keeps saying LATE when you are on time, raise this.</p>
    <label class="chk"><input type="checkbox" id="sim" ${settings.sim ? 'checked' : ''}> Virtual guitar (no mic, the app plays itself: for trying things out)</label>
  </main>`;
  const fill = async () => {
    const devs = await listInputs();
    $('#dev').innerHTML = '<option value="">Default microphone</option>' + devs.filter((d) => d.deviceId && d.deviceId !== 'default').map((d, i) => `<option value="${esc(d.deviceId)}" ${d.deviceId === settings.inputId ? 'selected' : ''}>${esc(d.label || 'Input ' + (i + 1))}</option>`).join('');
  };
  fill();
  $('#perm').onclick = async () => { settings.sim = false; $('#sim').checked = false; saveSettings(); if (await ensureInput()) fill(); };
  $('#dev').onchange = async () => { settings.inputId = $('#dev').value; saveSettings(); if (input?.kind === 'mic') input.stop(); await ensureInput(); };
  const sv = () => { $('#sv').textContent = settings.sensitivity; $('#lv').textContent = Math.round(settings.latency * 1000) + ' ms'; };
  $('#sens').oninput = () => { settings.sensitivity = +$('#sens').value; saveSettings(); sv(); };
  $('#lat').oninput = () => { settings.latency = +$('#lat').value; saveSettings(); sv(); };
  $('#sim').onchange = async () => { settings.sim = $('#sim').checked; saveSettings(); if (input) input.stop(); if (settings.sim) ensureInput(); };
  sv();
  let raf = 0;
  const loop = () => { raf = requestAnimationFrame(loop); if (input && input.kind !== 'none') { input.update(); $('#lvl').style.width = Math.min(100, Math.sqrt(input.level) * 220) + '%'; } };
  loop();
  stopScreen = () => cancelAnimationFrame(raf);
}

// ---------- boot ----------
route();
if ('serviceWorker' in navigator && location.protocol === 'https:') navigator.serviceWorker.register('./sw.js').catch(() => {});
// iOS / Chrome need a gesture before audio: resume on first touch
window.addEventListener('pointerdown', () => { try { if (input) audioCtx(); } catch {} }, { once: true });
