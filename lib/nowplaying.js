'use strict';

// Reads the OS media session (MPRIS over D-Bus via `busctl`) to know what's playing
// in Chrome (YouTube). No YouTube API needed. Pushes track info to the overlay WS.
// Bazzite is immutable so playerctl isn't installed — busctl (systemd) is always present.

const { execFile } = require('child_process');
const overlay = require('./overlay-client');

function busctl(args) {
  return new Promise((resolve) => {
    execFile('busctl', args, { timeout: 4000 }, (err, stdout) => resolve(err ? null : stdout));
  });
}

async function listPlayers() {
  const out = await busctl(['--user', 'list', '--no-pager']);
  if (!out) return [];
  return [...new Set([...out.matchAll(/org\.mpris\.MediaPlayer2\.[^\s]+/g)].map((m) => m[0]))];
}

async function getProp(inst, prop) {
  const out = await busctl(['--user', '--json=short', 'get-property', inst,
    '/org/mpris/MediaPlayer2', 'org.mpris.MediaPlayer2.Player', prop]);
  if (!out) return null;
  try { return JSON.parse(out); } catch { return null; }
}

async function read(inst) {
  const meta = await getProp(inst, 'Metadata');
  const pos = await getProp(inst, 'Position');
  const d = (meta && meta.data) || {};
  const g = (k) => (d[k] ? d[k].data : undefined);
  const artist = g('xesam:artist');
  return {
    title: g('xesam:title') || '',
    artist: Array.isArray(artist) ? artist.join(', ') : (artist || ''),
    album: g('xesam:album') || '',
    length: (g('mpris:length') || 0) / 1e6,        // microseconds -> seconds
    position: ((pos && pos.data) || 0) / 1e6,
  };
}

let lastSig = '';
async function tick() {
  try {
    const players = await listPlayers();
    let playing = null;
    let paused = null;
    for (const p of players) {
      const st = await getProp(p, 'PlaybackStatus');
      if (!st) continue;
      if (st.data === 'Playing') { if (!playing || /chrom/i.test(p)) playing = p; }
      else if (st.data === 'Paused' && !paused) paused = p;
    }
    const target = playing || paused;
    if (!target) return hideIfNeeded();
    const info = await read(target);
    if (!info.title) return hideIfNeeded();
    info.status = playing ? 'Playing' : 'Paused';
    overlay.broadcast({ type: 'nowplaying', ...info });
    lastSig = info.title + '|' + info.status;
  } catch { /* ignore transient errors */ }
}

function hideIfNeeded() {
  if (lastSig !== '__none__') { overlay.broadcast({ type: 'nowplaying', status: 'none' }); lastSig = '__none__'; }
}

let timer = null;
function start() {
  if (timer) clearInterval(timer);
  tick();
  timer = setInterval(tick, 2000);
  console.log('[nowplaying] polling media session every 2s');
}

module.exports = { start };
