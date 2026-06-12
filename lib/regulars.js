'use strict';

// Tracks how established each chatter is, PER CHANNEL, so moderation can tell a known
// regular (give the benefit of the doubt — timeout) from a brand-new throwaway (ban).
// Counts only clean messages (bot.js calls note() when a message passes moderation).
// Lightweight: an in-memory map flushed to data/regulars.json on a throttle.

const store = require('./store');

const THRESHOLD = Number(process.env.REGULAR_MIN_MSGS || 30); // clean messages to count as a regular
const MIN_DAYS = Number(process.env.REGULAR_MIN_DAYS || 2);   // ...seen across at least this many days

// key "channel|login" -> { n: clean msgs, days: distinct days seen, last: 'YYYY-MM-DD' }
const data = store.load('regulars', {});
let dirty = false;
let lastSave = 0;

const today = () => new Date().toISOString().slice(0, 10);
const key = (channel, login) => String(channel || '').toLowerCase().replace(/^#/, '') + '|' + String(login || '').toLowerCase();

function flush(force) {
  if (!dirty) return;
  if (!force && Date.now() - lastSave < 15000) return;
  store.save('regulars', data);
  dirty = false;
  lastSave = Date.now();
}

function note(channel, login) {
  const k = key(channel, login);
  const r = data[k] || { n: 0, days: 1, last: today() };
  r.n += 1;
  const t = today();
  if (r.last !== t) { r.days = (r.days || 1) + 1; r.last = t; }
  data[k] = r;
  dirty = true;
  flush(false);
}

function isRegular(channel, login) {
  const r = data[key(channel, login)];
  return !!r && r.n >= THRESHOLD && (r.days || 1) >= MIN_DAYS;
}

function stats(channel, login) { return data[key(channel, login)] || null; }

// Periodic flush so counts survive a restart even on quiet channels.
const iv = setInterval(() => flush(true), 20000);
if (iv.unref) iv.unref();

module.exports = { note, isRegular, stats, THRESHOLD, MIN_DAYS };
