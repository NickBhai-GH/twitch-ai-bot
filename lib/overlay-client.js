'use strict';

// The bot talks to the standalone overlay SERVICE over localhost HTTP, so the bot can
// restart/crash without ever disturbing the overlay, queue, or jukebox.

const BASE = 'http://127.0.0.1:' + (process.env.OVERLAY_PORT || 4747);

async function post(p, body) {
  try {
    const res = await fetch(BASE + p, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    });
    return res.ok ? res.json().catch(() => ({})) : null;
  } catch {
    return null; // overlay service down — fail soft, never block the bot
  }
}

// Fire-and-forget overlay event (ai reply / toast / nowplaying / control skip).
function broadcast(obj) { post('/emit', obj); }

// Queue operations (used by the song-request commands).
function queueAdd(query, by, byDisplay) { return post('/queue/add', { query, by, byDisplay }); }
async function queueList() {
  try { const r = await fetch(BASE + '/queue/list'); return r.ok ? r.json() : []; } catch { return []; }
}
function queueSkip() { return post('/queue/skip'); }
function queueClear() { return post('/queue/clear'); }
function queueRemove(pos) { return post('/queue/remove?pos=' + pos); }
function queueWrongsong(by) { return post('/queue/wrongsong', { by }); }

module.exports = { broadcast, queueAdd, queueList, queueSkip, queueClear, queueRemove, queueWrongsong };
