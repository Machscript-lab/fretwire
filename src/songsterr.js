// Load a guitar track from a Songsterr link, in the browser.
// Songsterr may block other sites from reading its data (CORS). When that happens the
// importer falls back to "open this link, copy everything, paste it here".
import { fromSongsterr } from './tab.js';

export const META_URL = (id) => `https://www.songsterr.com/api/meta/${id}`;
export const TRACK_URL = (m, idx) => `https://dqsljvtekg760.cloudfront.net/${m.songId}/${m.revisionId}/${m.image}/${idx}.json`;

export function songIdFromUrl(text) {
  const m = String(text).match(/songsterr\.com\/\S*?-s(\d+)(?:t\d+)?(?:[/?#]|$)/i) || String(text).match(/songsterr\.com\/api\/meta\/(\d+)/i);
  return m ? m[1] : null;
}

// Guitar-ish tracks first: not vocals, not drums.
export function guitarTracks(meta) {
  return (meta.tracks || [])
    .map((t, idx) => ({ ...t, idx }))
    .filter((t) => !t.isVocalTrack && t.instrumentId !== 1024 && Array.isArray(t.tuning) && !t.isEmpty);
}
export function defaultTrack(meta) {
  const g = guitarTracks(meta);
  return g.find((t) => t.idx === meta.popularTrackGuitar) || g.find((t) => /guitar/i.test(t.instrument)) || g[0];
}

async function getJSON(url) {
  const r = await fetch(url, { mode: 'cors', credentials: 'omit' });
  if (!r.ok) throw new Error(`HTTP ${r.status}`);
  return r.json();
}

export async function fetchMeta(id) {
  try { return await getJSON(META_URL(id)); } catch (e) { const err = new Error('blocked'); err.step = 'meta'; err.url = META_URL(id); throw err; }
}

export async function fetchTrack(meta, idx) {
  try {
    const track = await getJSON(TRACK_URL(meta, idx));
    return songFromTrack(meta, track);
  } catch (e) { const err = new Error('blocked'); err.step = 'track'; err.url = TRACK_URL(meta, idx); throw err; }
}

export function songFromTrack(meta, track) {
  const name = (track.name || '').split('|')[0].trim();
  return fromSongsterr(track, { title: meta?.title || track.name, artist: meta?.artist || '', source: meta ? `songsterr:${meta.songId}` : 'songsterr', track: name });
}
