'use strict';

// Twitch Helix REST wrapper. Handles reads (stream/channel/followage) and
// moderation actions (timeout/ban/delete/shoutout). Auto-refreshes the token on
// 401 via twitchtokengenerator's refresh endpoint (no client secret needed).
//
// CHANNEL_ID  = the streamer's channel (broadcaster_id for all calls).
// MODERATOR_ID = the account the bot is logged in as (moderator_id for mod actions).
// If the bot runs on the broadcaster's own account, set neither TWITCH_CHANNEL_ID
// (it falls back to TWITCH_USER_ID) — both are the same. For a separate bot
// account, set TWITCH_CHANNEL_ID to the streamer's id and TWITCH_USER_ID to the bot's.

const CLIENT_ID = process.env.TWITCH_CLIENT_ID;
const CHANNEL_ID = process.env.TWITCH_CHANNEL_ID || process.env.TWITCH_USER_ID;
const MODERATOR_ID = process.env.TWITCH_USER_ID;
let accessToken = process.env.TWITCH_ACCESS_TOKEN;
const refreshToken = process.env.TWITCH_REFRESH_TOKEN;

let scopes = [];
const cache = new Map();

function cached(key, ttlMs, fn) {
  const hit = cache.get(key);
  if (hit && Date.now() - hit.at < ttlMs) return Promise.resolve(hit.val);
  return Promise.resolve(fn()).then((val) => {
    cache.set(key, { at: Date.now(), val });
    return val;
  });
}

async function refresh() {
  if (!refreshToken) return false;
  try {
    const res = await fetch('https://twitchtokengenerator.com/api/refresh/' + refreshToken);
    const data = await res.json();
    if (data && data.success && data.token) {
      accessToken = data.token;
      console.log('[twitch] access token refreshed');
      return true;
    }
  } catch (e) {
    console.error('[twitch] refresh failed:', e.message);
  }
  return false;
}

async function helix(method, pathName, { query, body } = {}) {
  const url = new URL('https://api.twitch.tv/helix/' + pathName);
  if (query) for (const [k, v] of Object.entries(query)) if (v != null) url.searchParams.set(k, String(v));
  const opts = () => ({
    method,
    headers: {
      'Client-Id': CLIENT_ID,
      Authorization: 'Bearer ' + accessToken,
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let res = await fetch(url, opts());
  if (res.status === 401 && (await refresh())) res = await fetch(url, opts());
  return res;
}

async function loadScopes() {
  try {
    const res = await fetch('https://id.twitch.tv/oauth2/validate', {
      headers: { Authorization: 'OAuth ' + accessToken },
    });
    if (!res.ok) return [];
    const data = await res.json();
    scopes = data.scopes || [];
  } catch {
    scopes = [];
  }
  return scopes;
}

const hasScope = (s) => scopes.includes(s);

// ---- Reads (broadcaster_id = the channel) ----
async function getStream() {
  return cached('stream', 30000, async () => {
    const res = await helix('GET', 'streams', { query: { user_id: CHANNEL_ID } });
    const data = await res.json();
    return (data.data && data.data[0]) || null;
  });
}

async function getChannelInfo() {
  return cached('channel', 30000, async () => {
    const res = await helix('GET', 'channels', { query: { broadcaster_id: CHANNEL_ID } });
    const data = await res.json();
    return (data.data && data.data[0]) || null;
  });
}

// Live stream / channel info for ANY broadcaster id (home or a guest channel).
async function streamFor(broadcasterId) {
  const res = await helix('GET', 'streams', { query: { user_id: broadcasterId } });
  const data = await res.json();
  return (data.data && data.data[0]) || null;
}
async function channelFor(broadcasterId) {
  const res = await helix('GET', 'channels', { query: { broadcaster_id: broadcasterId } });
  const data = await res.json();
  return (data.data && data.data[0]) || null;
}

async function getUserByLogin(login) {
  const res = await helix('GET', 'users', { query: { login: login.toLowerCase() } });
  const data = await res.json();
  return (data.data && data.data[0]) || null;
}

// Resolve a channel login -> broadcaster_id (cached 24h). Used so mod actions can target
// friends' channels (a guest channel, a guest channel), not just the home channel.
async function channelId(login) {
  const l = String(login || '').toLowerCase().replace(/^#/, '');
  if (!l || l === (process.env.TWITCH_CHANNEL || '').toLowerCase()) return CHANNEL_ID;
  return cached('cid:' + l, 24 * 60 * 60 * 1000, async () => {
    const u = await getUserByLogin(l);
    return (u && u.id) || null;
  });
}

async function getFollowedAt(userId) {
  const res = await helix('GET', 'channels/followers', {
    query: { broadcaster_id: CHANNEL_ID, user_id: userId },
  });
  const data = await res.json();
  return (data.data && data.data[0] && data.data[0].followed_at) || null;
}

// ---- Moderation actions (broadcaster_id = channel, moderator_id = bot account) ----
// broadcasterId defaults to the home channel; pass a friend's channel id to act there.
async function timeout(userId, duration, reason, broadcasterId) {
  return helix('POST', 'moderation/bans', {
    query: { broadcaster_id: broadcasterId || CHANNEL_ID, moderator_id: MODERATOR_ID },
    body: { data: { user_id: userId, duration, reason: (reason || '').slice(0, 500) } },
  });
}

async function ban(userId, reason, broadcasterId) {
  return helix('POST', 'moderation/bans', {
    query: { broadcaster_id: broadcasterId || CHANNEL_ID, moderator_id: MODERATOR_ID },
    body: { data: { user_id: userId, reason: (reason || '').slice(0, 500) } },
  });
}

async function deleteMessage(messageId, broadcasterId) {
  return helix('DELETE', 'moderation/chat', {
    query: { broadcaster_id: broadcasterId || CHANNEL_ID, moderator_id: MODERATOR_ID, message_id: messageId },
  });
}

async function shoutout(toBroadcasterId) {
  return helix('POST', 'chat/shoutouts', {
    query: {
      from_broadcaster_id: CHANNEL_ID,
      to_broadcaster_id: toBroadcasterId,
      moderator_id: MODERATOR_ID,
    },
  });
}

module.exports = {
  loadScopes, hasScope, get scopes() { return scopes; },
  getStream, getChannelInfo, streamFor, channelFor, getUserByLogin, getFollowedAt, channelId,
  timeout, ban, deleteMessage, shoutout, helix,
  CHANNEL_ID, MODERATOR_ID,
};
