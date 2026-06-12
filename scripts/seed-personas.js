'use strict';

// One-off (idempotent) seed of personas.db from the bot's existing hand-written
// knowledge, so the persona memory starts with everything the bot already "knew"
// instead of from zero:
//   - data/lore.json   -> home-channel regulars (note becomes the initial summary)
//   - data/regulars.json -> message counts + any regulars without a lore note
//   - data/guests.json -> per guest-channel "people" (note becomes initial summary)
// Run: node scripts/seed-personas.js

const fs = require('fs');
const path = require('path');
const personas = require('../lib/personas');

const DATA = path.join(__dirname, '..', 'data');
const readJSON = (f, d) => { try { return JSON.parse(fs.readFileSync(path.join(DATA, f), 'utf8')); } catch { return d; } };
const loginOf = (s) => String(s || '').toLowerCase().replace(/^@/, '').replace(/[^a-z0-9_]/g, '');

const HOME = (process.env.TWITCH_CHANNEL || 'nickbhai').toLowerCase().replace(/^#/, '');

const regs = readJSON('regulars.json', {});   // "channel|login" -> {n, days, last}
const lore = readJSON('lore.json', {});
const guests = readJSON('guests.json', {});

let seeded = 0;

// 1. Home regulars from lore: their hand-written note IS the starting summary.
if (Array.isArray(lore.regulars)) {
  for (const r of lore.regulars) {
    if (!r || !r.name) continue;
    const lg = loginOf(r.name);
    const c = regs[`${HOME}|${lg}`] || {};
    personas.seed(HOME, lg, r.name, r.note || '', c.n || 0, c.last || null);
    seeded++;
  }
}

// 2. Guest-channel people: note IS the starting summary, keyed to that channel.
for (const [ch, meta] of Object.entries(guests)) {
  if (!meta || !Array.isArray(meta.people)) continue;
  for (const p of meta.people) {
    if (!p || !p.name) continue;
    personas.seed(ch.toLowerCase(), loginOf(p.login || p.name), p.name, p.note || '', 0, null);
    seeded++;
  }
}

// 3. Anyone with message counts but no note yet: create a tracked row (blank summary,
//    so the live condenser will build them up over time).
for (const [k, v] of Object.entries(regs)) {
  const [ch, lg] = k.split('|');
  if (!ch || !lg) continue;
  if (!personas.get(ch, lg)) { personas.seed(ch, lg, null, '', v.n || 0, v.last || null); seeded++; }
}

console.log(`seeded ${seeded} persona rows`);
console.log('stats:', JSON.stringify(personas.stats()));
