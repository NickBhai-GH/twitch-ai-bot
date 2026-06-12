'use strict';

// Resolve WHO a message is aimed at, so moderation can judge by relationship. Builds a
// per-channel index of known people (home: lore.json regulars + their "aka" nicknames;
// guests: guests.json people) and classifies @mentions / named references as
// streamer / known-member / (ignored if unknown). Heuristic + tolerant on nicknames.

const fs = require('fs');
const path = require('path');

const DATA = path.join(__dirname, '..', 'data');
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch { return d; } };
const norm = (s) => String(s || '').toLowerCase().replace(/^#/, '');
const tok = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9_]/g, '').replace(/s$/, '');

let cache = { at: 0, byChannel: new Map() };
const TTL = 5 * 60 * 1000;

function knownFor(channel) {
  const ch = norm(channel);
  if (Date.now() - cache.at > TTL) cache = { at: Date.now(), byChannel: new Map() };
  if (cache.byChannel.has(ch)) return cache.byChannel.get(ch);
  const lore = readJSON('lore.json', {});
  const guests = readJSON('guests.json', {});
  const home = (process.env.TWITCH_CHANNEL || '').toLowerCase().replace(/^#/, '');
  const names = new Set();
  const add = (n) => { const t = tok(n); if (t.length >= 3) names.add(t); };
  const addAka = (note) => { const m = /\baka\s+([A-Za-z0-9 /]+)/i.exec(note || ''); if (m) m[1].split('/').forEach((x) => add(x.trim())); };
  if (ch === home) {
    for (const r of (lore.regulars || [])) { if (r && r.name) { add(r.name); addAka(r.note); } }
  } else {
    for (const p of ((guests[ch] || {}).people || [])) { if (p && p.name) { add(p.login || p.name); add(p.name); addAka(p.note); } }
  }
  const idx = { names, owner: norm(lore.owner || home) };
  cache.byChannel.set(ch, idx);
  return idx;
}

// Common words that happen to be substrings of names (e.g. "with" ⊂ "a guest channel") —
// never treat these as targets even when fuzzy-matching.
const STOP = new Set(('a an and the to of in on at is it im i you u we they he she this that with into your you'
  + ' for from out off up down get got go come bring take put make let his her their our my me us them'
  + ' game gg lol lmao bro man dude guys all ass shovel kill dead win lose play queue lobby team noob ez'
  + ' yes no ok okay yeah nah what who why how when where here there now then just like really very').split(/\s+/));

function classify(word, idx, broadcasterLogin, selfLogin) {
  const t = tok(word);
  if (!t || t.length < 3) return null;
  if (t === selfLogin) return null; // don't count self-reference as a target
  if (t === idx.owner || (broadcasterLogin && t === tok(broadcasterLogin))) return { name: word, kind: 'streamer' };
  for (const n of idx.names) {
    if (t === n) return { name: word, kind: 'known' };                       // exact name/aka/login: any length
    if (t.length >= 5 && !STOP.has(t) && (n.includes(t) || t.includes(n))) return { name: word, kind: 'known' }; // fuzzy: long, non-common only
  }
  return null;
}

// Returns classified targets found in the message (deduped). Empty = no known target.
function resolveTargets(channel, message, broadcasterLogin, selfLogin) {
  const idx = knownFor(channel);
  const self = tok(selfLogin);
  const out = [], seen = new Set();
  for (const raw of String(message || '').split(/\s+/)) {
    const w = raw.replace(/^@/, '').replace(/['’]s\b/i, '');
    const c = classify(w, idx, broadcasterLogin, self);
    if (c) { const k = c.kind + ':' + tok(w); if (!seen.has(k)) { seen.add(k); out.push(c); } }
  }
  return out;
}

// One-line summary of targets for the judge prompt.
function describe(targets) {
  if (!targets.length) return '';
  return targets.map((t) => `${t.name} (${t.kind === 'streamer' ? 'the streamer/host' : 'an established member here'})`).join(', ');
}

module.exports = { resolveTargets, describe, knownFor };
