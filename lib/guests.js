'use strict';

// Per-guest-channel records for friends' channels: pronouns (so the bot never guesses
// gender) + a short "about" note for context. Source of truth = data/guests.json,
// keyed by lowercase Twitch login. Hand-editable; changes are picked up on the next
// reply via an mtime check (no restart needed). Example entry:
//   "a guest channel": { "pronouns": "she/her", "about": "a guest streamer — a PNGTuber from Mumbai." }

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'guests.json');

let cache = { mtime: -1, data: {} };

function all() {
  let st;
  try {
    st = fs.statSync(FILE);
  } catch {
    cache = { mtime: -1, data: {} };
    return cache.data;
  }
  if (st.mtimeMs === cache.mtime) return cache.data;
  try {
    const parsed = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    cache = { mtime: st.mtimeMs, data: parsed && typeof parsed === 'object' ? parsed : {} };
  } catch (e) {
    console.error('[guests] parse failed, keeping last good copy:', e.message);
    cache.mtime = st.mtimeMs; // don't re-parse a broken file every call
  }
  return cache.data;
}

// Meta for one channel ({} if none) and the list of configured guest logins.
const get = (login) => all()[String(login).toLowerCase()] || {};
const logins = () => Object.keys(all());

module.exports = { all, get, logins };
