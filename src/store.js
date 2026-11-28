// Song library + settings in localStorage (per device).
const SONGS = 'fretwire.songs.v1';
const SETTINGS = 'fretwire.settings.v1';

function read(key, fallback) {
  try { const v = localStorage.getItem(key); return v ? JSON.parse(v) : fallback; } catch { return fallback; }
}
function write(key, v) {
  try { localStorage.setItem(key, JSON.stringify(v)); return true; } catch { return false; }
}

export const settings = Object.assign(
  { inputId: '', sim: false, speed: 1, mode: 'wait', sensitivity: 6, latency: 0.06, metronome: false, zoom: 1 },
  read(SETTINGS, {})
);
export function saveSettings() { write(SETTINGS, settings); }

export function listSongs() { return read(SONGS, []); }
export function getSong(id) { return listSongs().find((s) => s.id === id); }
export function addSong(song) {
  const all = listSongs();
  const id = 's' + Date.now().toString(36);
  const entry = { id, title: song.title, artist: song.artist, track: song.track || '', added: Date.now(), best: null, song };
  all.unshift(entry);
  if (!write(SONGS, all)) throw new Error('Storage is full: remove a song first.');
  return entry;
}
export function updateSong(id, patch) {
  const all = listSongs(); const s = all.find((x) => x.id === id);
  if (s) { Object.assign(s, patch); write(SONGS, all); }
}
export function removeSong(id) { write(SONGS, listSongs().filter((s) => s.id !== id)); }
