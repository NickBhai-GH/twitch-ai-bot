'use strict';

// Trust signals for relationship-aware moderation: how established/legit a sender is,
// so the judge can tell a long-time community member's edgy banter from a fresh
// account aiming the same words at someone. Follow-age (home channel) is the strong
// signal; account-age is the universal fallback. Cached to avoid hammering Helix.

const twitch = require('./twitch');

const cache = new Map(); // login -> { at, foll, acct, follows }
const TTL = Number(process.env.SOCIAL_TTL || 30 * 60) * 1000;

const daysSince = (iso) => (iso ? Math.floor((Date.now() - new Date(iso).getTime()) / 86400000) : null);

// Returns { followDays, accountDays, follows } for a user. followDays only meaningful on the
// home channel (Helix follower lookup targets the home broadcaster + needs moderator:read:followers).
async function signals(channel, login, userId) {
  const key = (login || '').toLowerCase();
  if (!key || !userId) return { followDays: null, accountDays: null, follows: null };
  const c = cache.get(key);
  if (c && Date.now() - c.at < TTL) return c.val;

  let followDays = null, follows = null, accountDays = null;
  // Account age (works for any user, no special scope).
  try {
    const u = await twitch.getUserByLogin(key);
    accountDays = u && u.created_at ? daysSince(u.created_at) : null;
  } catch (e) { /* best effort */ }
  // Follow age — home channel only, and only if the token has the scope.
  const home = (process.env.TWITCH_CHANNEL || '').toLowerCase().replace(/^#/, '');
  const isHome = String(channel || '').toLowerCase().replace(/^#/, '') === home;
  if (isHome && (!twitch.hasScope || twitch.hasScope('moderator:read:followers'))) {
    try {
      const f = await twitch.getFollowedAt(userId);
      follows = !!f;
      followDays = daysSince(f);
    } catch (e) { /* scope/permission — leave null */ }
  }
  const val = { followDays, accountDays, follows };
  cache.set(key, { at: Date.now(), val });
  return val;
}

// Human-readable trust line for the judge prompt. `standing` = caller's regular/msg summary.
function describe(sig, standing) {
  const parts = [];
  if (standing) parts.push(standing);
  if (sig.follows === false) parts.push('NOT following the channel');
  else if (sig.followDays != null) parts.push(`following for ${sig.followDays} day(s)`);
  if (sig.accountDays != null) {
    parts.push(`Twitch account is ${sig.accountDays} day(s) old${sig.accountDays <= 14 ? ' (BRAND NEW)' : ''}`);
  }
  return parts.join('; ');
}

module.exports = { signals, describe };
