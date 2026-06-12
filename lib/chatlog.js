'use strict';

// Append-only chat capture for later review / model-improvement work.
// One JSON object per line in data/chatlog/<YYYY-MM-DD>.jsonl.
// Fire-and-forget: never blocks or throws into the message hot path.
// Toggle off with ENABLE_CHATLOG=false in .env.
//
// Entry shapes:
//   {ts, type:'msg', user, level, text}                 every human chat line (incl. moderated ones)
//   {ts, type:'ai',  user, question, reply}             a successful @mention reply (the key training pair)
//   {ts, type:'ai',  user, question, error}             an @mention where the brain failed

const fs = require('fs');
const path = require('path');

const DIR = path.join(__dirname, '..', 'data', 'chatlog');
const enabled = () => process.env.ENABLE_CHATLOG !== 'false';

let ready = false;
function ensureDir() {
  if (ready) return;
  try { fs.mkdirSync(DIR, { recursive: true }); ready = true; } catch {}
}

function fileFor(now) {
  return path.join(DIR, now.toISOString().slice(0, 10) + '.jsonl');
}

function log(entry) {
  if (!enabled()) return;
  ensureDir();
  const now = new Date();
  const rec = { ts: now.toISOString(), ...entry };
  try {
    fs.appendFile(fileFor(now), JSON.stringify(rec) + '\n', () => {});
  } catch {}
}

module.exports = { log, DIR };
