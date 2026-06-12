'use strict';

// Twitch EventSub over WebSocket — used ONLY for follows (follows are not in IRC,
// so tmi.js can't see them; subs/cheers/raids come through tmi.js instead).
// Requires the bot token to have moderator:read:followers. Uses Node's global WebSocket.

const twitch = require('./twitch');

const WS_URL = 'wss://eventsub.wss.twitch.tv/ws';

// start(onFollow): onFollow({ name, login, id }) fires on each channel.follow event.
function start(onFollow) {
  let ws = null;            // the CURRENT socket; older sockets must not act
  let stopped = false;
  let reconnectTimer = null;

  // One pending reconnect at a time — without this, every dead socket's close handler
  // schedules its own reconnect and they pile up into parallel sessions after a net flap.
  function scheduleReconnect() {
    if (stopped || reconnectTimer) return;
    reconnectTimer = setTimeout(() => { reconnectTimer = null; connect(); }, 3000);
  }

  function connect(url) {
    const sock = new WebSocket(url || WS_URL);
    ws = sock;
    let replaced = false; // set when WE deliberately swap this socket (session_reconnect)

    sock.addEventListener('message', async (ev) => {
      let msg;
      try { msg = JSON.parse(ev.data); } catch { return; }
      const type = msg.metadata && msg.metadata.message_type;

      if (type === 'session_welcome') {
        await subscribeFollow(msg.payload.session.id);
      } else if (type === 'session_reconnect') {
        // Twitch is rotating the socket: open the new URL, mark this one replaced so its
        // close handler does NOT spawn another reconnect, then drop it.
        replaced = true;
        connect(msg.payload.session.reconnect_url);
        try { sock.close(); } catch {}
      } else if (type === 'notification' && msg.metadata.subscription_type === 'channel.follow') {
        const e = msg.payload.event || {};
        try { onFollow({ name: e.user_name || e.user_login, login: e.user_login, id: e.user_id }); } catch {}
      } else if (type === 'revocation') {
        console.error('[eventsub] subscription revoked:', msg.payload && msg.payload.subscription && msg.payload.subscription.status);
      }
    });

    sock.addEventListener('close', () => {
      // Only the current, non-deliberately-replaced socket may trigger a reconnect. A stale
      // socket (already superseded) firing close must be ignored, or reconnects multiply.
      if (stopped || replaced || ws !== sock) return;
      scheduleReconnect();
    });
    sock.addEventListener('error', () => { try { sock.close(); } catch {} });
  }

  // Remove leftover channel.follow subscriptions from prior (now-dead) sessions. Twitch
  // dedupes follow subs by condition, not by session, so a lingering websocket_disconnected
  // sub makes the fresh POST 409 — leaving the new session with no working sub (dropped
  // follows) and stacking duplicate alerts when several survive. Delete all but `keep`.
  async function deleteStaleFollows(keepSessionId) {
    try {
      const res = await twitch.helix('GET', 'eventsub/subscriptions', { query: { type: 'channel.follow' } });
      if (!res.ok) return;
      const data = await res.json();
      for (const s of (data && data.data) || []) {
        const sid = s.transport && s.transport.session_id;
        if (keepSessionId && sid === keepSessionId) continue;
        try {
          await twitch.helix('DELETE', 'eventsub/subscriptions', { query: { id: s.id } });
          console.log('[eventsub] removed stale follow sub', s.id, '(' + s.status + ')');
        } catch {}
      }
    } catch (e) {
      console.error('[eventsub] stale-sub cleanup failed:', e.message);
    }
  }

  async function subscribeFollow(sessionId) {
    // Clear any old-session follow subs first so the new POST can't 409 against a dead one.
    await deleteStaleFollows(sessionId);
    try {
      const res = await twitch.helix('POST', 'eventsub/subscriptions', {
        body: {
          type: 'channel.follow',
          version: '2',
          condition: {
            broadcaster_user_id: String(twitch.CHANNEL_ID),
            moderator_user_id: String(twitch.MODERATOR_ID),
          },
          transport: { method: 'websocket', session_id: sessionId },
        },
      });
      if (res.status === 202) console.log('[eventsub] channel.follow subscribed');
      else if (res.status === 409) console.log('[eventsub] channel.follow already subscribed');
      else if (res.status === 403) console.error('[eventsub] follow subscribe FORBIDDEN — token missing moderator:read:followers');
      else console.error('[eventsub] follow subscribe unexpected status', res.status, (await res.text()).slice(0, 200));
    } catch (e) {
      console.error('[eventsub] follow subscribe failed:', e.message);
    }
  }

  connect();
  return { stop() { stopped = true; if (reconnectTimer) clearTimeout(reconnectTimer); try { ws.close(); } catch {} } };
}

module.exports = { start };
