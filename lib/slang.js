'use strict';

// Internet / Twitch slang glossary, injected into the chat prompt (home + guest) so the
// local 8B understands current memes it was never trained on (e.g. "six seven"). This is
// RETRIEVAL, not training — the 8B can't learn new facts by fine-tuning, but it can read a
// dictionary. Source of truth = data/slang.json (hand-editable; mtime-cached so edits apply
// on the next reply, no restart). Add the next dumb meme as one line.

const fs = require('fs');
const path = require('path');

const FILE = path.join(__dirname, '..', 'data', 'slang.json');

let cache = { mtime: -1, block: '' };

function render(data) {
  const terms = (data && data.terms) || {};
  const lines = Object.keys(terms)
    .filter((k) => k && !k.startsWith('_'))
    .map((k) => `- ${k}: ${terms[k]}`);
  return lines.join('\n');
}

// Returns the rendered slang block (empty string if missing/unparseable).
function block() {
  let st;
  try {
    st = fs.statSync(FILE);
  } catch {
    cache = { mtime: -1, block: '' };
    return '';
  }
  if (st.mtimeMs === cache.mtime) return cache.block;
  try {
    const data = JSON.parse(fs.readFileSync(FILE, 'utf8'));
    cache = { mtime: st.mtimeMs, block: render(data) };
  } catch (e) {
    console.error('[slang] parse failed, keeping last good copy:', e.message);
    cache.mtime = st.mtimeMs; // don't re-parse a broken file every call
  }
  return cache.block;
}

module.exports = { block };
