'use strict';

// Each channel's live TITLE + CATEGORY, pulled from Twitch so the AI knows what's actually
// happening (co-working vs gaming vs IRL) instead of guessing.
//
// ON-DEMAND, not a background loop: this data is only ever read when the bot is @mentioned,
// so we refresh a channel lazily right before a reply — and at most once per CADENCE (5 min).
// No mentions => no polling at all (so it's idle-free with no timer to "stop"). Saves resources.

const twitch = require('./twitch');

const CADENCE_MS = Number(process.env.LIVECTX_CADENCE_MS || 300000); // don't re-poll a channel more often than this
const norm = (c) => String(c || '').toLowerCase().replace(/^#/, '');

const state = new Map(); // login -> { live, category, title, fetchedAt }

async function refreshOne(login) {
  const l = norm(login);
  try {
    const id = await twitch.channelId(l);
    if (!id) return;
    const s = await twitch.streamFor(id);
    if (s) { state.set(l, { live: true, category: s.game_name || '', title: s.title || '', fetchedAt: Date.now() }); return; }
    const c = await twitch.channelFor(id);
    state.set(l, { live: false, category: (c && c.game_name) || '', title: (c && c.title) || '', fetchedAt: Date.now() });
  } catch { /* keep previous state on transient errors */ }
}

// Refresh this channel if we have no data or it's older than CADENCE. Awaited so the reply
// that triggered it uses fresh data. Call right before building a reply (i.e. on a mention).
async function ensureFresh(login) {
  const s = state.get(norm(login));
  if (s && Date.now() - s.fetchedAt < CADENCE_MS) return; // still fresh — no poll
  await refreshOne(login);
}

function get(login) { return state.get(norm(login)) || null; }

// A quiet-context one-liner for the system prompt, or '' if nothing is known yet.
function line(login) {
  const s = get(login);
  if (!s || (!s.category && !s.title)) return '';
  const bits = [];
  if (s.category) bits.push(`category "${s.category}"`);
  if (s.title) bits.push(`title "${s.title}"`);
  return `${s.live ? 'LIVE right now' : 'Currently set'} — ${bits.join(', ')}.`;
}

function start() {
  console.log(`[livectx] on-demand: refreshes a channel (max once / ${Math.round(CADENCE_MS / 1000)}s) when the bot is @mentioned there; idle = no polling`);
}

module.exports = { start, ensureFresh, get, line };
