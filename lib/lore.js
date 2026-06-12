'use strict';

// Channel lore glossary: regulars, in-jokes, and the chat's vibe/language. Injected
// into the chat system prompt (see lib/ai.js buildChatSystem) so the local 8B brain
// stops whiffing on channel-specific references it was never trained on.
//
// Source of truth = data/lore.json (hand-editable). Changes are picked up on the next
// reply via an mtime check — no bot restart needed, so you can tune it mid-stream.

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'lore.json');

let cache = { mtime: -1, block: '', data: {} };

function render(lore) {
  const parts = [];
  if (lore.channel) parts.push(lore.channel);
  if (lore.vibe) parts.push('Vibe: ' + lore.vibe);
  if (Array.isArray(lore.regulars) && lore.regulars.length) {
    parts.push('Regulars:\n' + lore.regulars
      .filter((r) => r && r.name)
      .map((r) => `- ${r.name}: ${r.note || ''}`.trim())
      .join('\n'));
  }
  if (Array.isArray(lore.injokes) && lore.injokes.length) {
    parts.push('In-jokes & references:\n' + lore.injokes.map((j) => '- ' + j).join('\n'));
  }
  return parts.join('\n\n');
}

// Re-reads + reparses lore.json only when its mtime changes; otherwise serves cache.
function refresh() {
  let st;
  try {
    st = fs.statSync(FILE);
  } catch {
    cache = { mtime: -1, block: '', data: {} };
    return;
  }
  if (st.mtimeMs === cache.mtime) return;
  try {
    const lore = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    cache = { mtime: st.mtimeMs, block: render(lore), data: lore && typeof lore === 'object' ? lore : {} };
  } catch (e) {
    console.error('[lore] parse failed, keeping last good copy:', e.message);
    cache.mtime = st.mtimeMs; // don't re-parse a broken file every call
  }
}

// Returns the rendered lore block (empty string if the file is missing/unparseable).
function block() {
  refresh();
  return cache.block;
}

// Lowercase login of the channel owner (so the bot can recognise the broadcaster himself).
function owner() {
  refresh();
  return String(cache.data.owner || '').toLowerCase().replace(/^#/, '');
}

// The streamer (the broadcaster) profile used to hype/glaze the owner. Null if not configured.
function streamer() {
  refresh();
  const s = cache.data.streamer;
  return s && typeof s === 'object' ? s : null;
}

// Normalise a login/name for loose matching: lowercase, strip everything non-alphanumeric.
const normName = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

// Find a regular's note by login (matches r.login if set, else a loose match on r.name).
function regular(login) {
  refresh();
  const want = normName(login);
  if (!want) return null;
  const list = Array.isArray(cache.data.regulars) ? cache.data.regulars : [];
  const hit = list.find((r) => r && (normName(r.login) === want || normName(r.name) === want));
  return hit ? { name: hit.name, note: hit.note || '' } : null;
}

module.exports = { block, owner, streamer, regular };
