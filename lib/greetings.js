'use strict';

// Thank-you messages for follows / subs / cheers / raids — two layers:
//   • CHAT layer:  render()      → posted to Twitch chat (text, emoji ok).
//   • VOICE layer: renderVoice() → spoken by Virtual the broadcaster on the overlay (TTS, no emoji).
// Templates are hand-editable: data/greetings.json (chat) + data/greetings-voice.json (voice).
// Placeholders: {user} {months} {recipient} {count} {bits} {viewers}
// Master toggle: ENABLE_GREETINGS=false in .env (chat). Voice is gated in bot.js.

const store = require('./store');

const DEFAULTS = {
  follow:     'Thanks for the follow, {user}! Welcome in 💜',
  sub:        '{user} just subscribed — thank you so much! 🎉 Welcome to the fam',
  resub:      '{user} resubbed for {months} months! Absolute legend 🙌',
  subgift:    '{user} gifted a sub to {recipient}! So generous 🎁',
  submystery: '{user} just gifted {count} subs to the community! 🎁 What a hero',
  cheer:      'Thanks for the {bits} bits, {user}! ✨',
  raid:       'RAID! Welcome {user} and the {viewers} raiders — make yourselves at home 🚀',
};

// Spoken lines: emoji-free and phrased to sound natural read aloud by Kokoro.
const VOICE_DEFAULTS = {
  follow:     'New follower! Thank you {user} for the follow. Welcome in.',
  sub:        '{user} just subscribed. Thank you so much, and welcome to the fam.',
  resub:      '{user} resubscribed for {months} months. Absolute legend.',
  subgift:    '{user} gifted a sub to {recipient}. So generous.',
  submystery: '{user} just gifted {count} subs to the community. What a hero.',
  cheer:      'Thank you {user} for the {bits} bits.',
  raid:       'Raid! Welcome {user} and the {viewers} raiders. Make yourselves at home.',
};

// Short on-screen label shown above the spoken alert bubble.
const VOICE_LABELS = {
  follow: 'NEW FOLLOWER', sub: 'NEW SUB', resub: 'RESUB', subgift: 'SUB GIFT',
  submystery: 'GIFTED SUBS', cheer: 'BITS', raid: 'RAID',
};

const enabled = () => process.env.ENABLE_GREETINGS !== 'false';

function fill(t, vars = {}) {
  return t.replace(/\{(\w+)\}/g, (_, k) => (vars[k] != null ? String(vars[k]) : ''));
}

// Chat layer.
function render(kind, vars = {}) {
  if (!enabled()) return null;
  const t = { ...DEFAULTS, ...store.load('greetings', {}) }[kind];
  return t ? fill(t, vars) : null;
}

// Voice layer. Strips emoji / pictographs so the TTS server never tries to read them.
function stripForSpeech(s) {
  return s
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2190}-\u{21FF}\u{2B00}-\u{2BFF}️]/gu, '')
    .replace(/\s{2,}/g, ' ')
    .trim();
}
function renderVoice(kind, vars = {}) {
  const t = { ...VOICE_DEFAULTS, ...store.load('greetings-voice', {}) }[kind];
  return t ? stripForSpeech(fill(t, vars)) : null;
}
function voiceLabel(kind) { return VOICE_LABELS[kind] || 'ALERT'; }

// ── Follow dedupe ──
// One follower is only ever greeted once per bot session (Twitch re-sends follow events).
// NO automatic flood cap: a legit burst (e.g. 500 real follows from a big-streamer collab)
// must ALL be spoken. A fake-follow flood is stopped MANUALLY via the dashboard alerts-pause
// (see lib/alertpause.js) — the broadcaster hits pause and every spoken alert goes silent until resumed.
const thanked = new Set();
let chatWin = 0, chatCount = 0;

function shouldThankFollow(login) {
  const key = (login || '').toLowerCase();
  if (!key || thanked.has(key)) return false;
  thanked.add(key);
  const now = Date.now();
  if (now - chatWin > 60000) { chatWin = now; chatCount = 0; }
  if (++chatCount > 12) return false; // >12 follows/min = likely a bot raid; go quiet
  return true;
}

function shouldVoiceFollow(login) {
  const key = (login || '').toLowerCase();
  if (!key || thanked.has(key)) return false; // dedupe re-sent events; every unique follow speaks
  thanked.add(key);
  return true;
}

module.exports = { render, renderVoice, voiceLabel, shouldThankFollow, shouldVoiceFollow, DEFAULTS, VOICE_DEFAULTS };
