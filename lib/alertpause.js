'use strict';

// Honors the MANUAL "alerts paused" switch on Nick's stream dashboard (the mobile control
// at stream.nickbhai.xyz/m). We subscribe to the dashboard's WS and track its alerts state.
// When Nick hits pause, the dashboard already mutes its own ON-SCREEN alert popups; this lets
// us ALSO mute Virtual Nick's spoken (AUDIO) alerts. One tap kills both audio + on-screen
// alerts — the dashboard alerts TAB keeps logging them for review.
//
// There is intentionally NO automatic flood cap on alerts: a legit burst (a big-streamer
// collab dumping 500 real follows) must all come through. Stopping a fake-follow flood is
// a MANUAL action — Nick hits pause.
//
// Fail behavior: starts NOT paused (speak), and keeps the last known state across brief
// WS drops (reconnects every 5s and re-syncs on connect, since the dashboard sends current
// state immediately). So a transient blip never flips the behavior, and if Nick paused
// during an attack and the dashboard later drops, the voice stays muted.

const WebSocket = require('ws');

// Optional integration: a stream-dashboard WebSocket that broadcasts an "alerts
// paused" state. Leave DASHBOARD_WS_URL unset to disable this module entirely.
const URL = process.env.DASHBOARD_WS_URL || '';
let paused = false;
let connected = false;
let ws = null;
let retryTimer = null;

function connect() {
  try { ws = new WebSocket(URL); } catch { return retry(); }
  ws.on('open', () => { connected = true; console.log('[alertpause] connected to dashboard'); });
  ws.on('message', (d) => {
    try {
      const m = JSON.parse(d);
      if (m.type === 'state' && m.data && typeof m.data.alerts === 'boolean') {
        const next = m.data.alerts === false; // dashboard alerts:false === paused
        if (next !== paused) console.log(`[alertpause] alerts ${next ? 'PAUSED' : 'LIVE'} (from dashboard)`);
        paused = next;
      }
    } catch {}
  });
  ws.on('close', () => { connected = false; retry(); });
  ws.on('error', () => {}); // 'close' fires next and handles the retry
}

function retry() {
  if (retryTimer) return;
  retryTimer = setTimeout(() => { retryTimer = null; connect(); }, 5000);
}

function start() {
  if (!URL) { console.log('[alertpause] DASHBOARD_WS_URL unset — dashboard pause integration disabled'); return; }
  connect();
}
function isPaused() { return paused; }
function isConnected() { return connected; }

module.exports = { start, isPaused, isConnected };
