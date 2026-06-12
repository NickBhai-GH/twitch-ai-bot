'use strict';

// Pulls 7TV emote names (the broadcaster's channel set + 7TV global) and treats them as "safe
// words": text-based moderation strips them before checking, so 7TV emote spam like
// "KEKW KEKW KEKW" or oddly-cased emote names never trip caps/spam/banned filters.
// 7TV emotes are NOT in Twitch's emote tags, so this is the only way to know them.

// The CHANNEL's 7TV set (broadcaster), not whatever account the bot runs as — so
// this stays correct when the bot moves to a separate mod/bot account.
const USER_ID = process.env.TWITCH_CHANNEL_ID || process.env.TWITCH_USER_ID;
let names = new Set();

async function fetchJson(url) {
  const res = await fetch(url, { headers: { 'User-Agent': 'twitch-ai-bot' } });
  if (!res.ok) throw new Error('HTTP ' + res.status);
  return res.json();
}

async function refresh() {
  const next = new Set();
  try {
    const ch = await fetchJson(`https://7tv.io/v3/users/twitch/${USER_ID}`);
    for (const e of (ch && ch.emote_set && ch.emote_set.emotes) || []) if (e && e.name) next.add(e.name);
  } catch { /* channel set unavailable — keep going with global */ }
  try {
    const g = await fetchJson('https://7tv.io/v3/emote-sets/global');
    for (const e of (g && g.emotes) || []) if (e && e.name) next.add(e.name);
  } catch { /* global unavailable */ }
  if (next.size) names = next; // only replace on a successful non-empty fetch
  return names.size;
}

// Remove whitespace-delimited tokens that exactly match a 7TV emote name (case-sensitive,
// like Twitch). Only affects what filters SEE, never what's displayed in chat.
function strip(text) {
  if (!names.size || !text) return text;
  return text.split(/\s+/).filter((t) => !names.has(t)).join(' ');
}

const size = () => names.size;
const has = (name) => names.has(name);

// Initial load + refresh every 30 min (emotes get added/removed over time).
refresh().then((n) => console.log(`[7tv] loaded ${n} emote names as safe words`)).catch(() => {});
setInterval(() => refresh().catch(() => {}), 30 * 60 * 1000);

module.exports = { refresh, strip, size, has };
