'use strict';

// Background pass that turns a user's buffered raw chat lines into a SHORT persona
// note. Decoupled from ai.js so it can be run from a timer/CLI or tested in isolation.
// Routes through the SAME headless Claude CLI the rest of the bot uses (chat + judge):
// these notes get injected into what the bot SAYS on stream, so a local 3B's guesses
// about real viewers are not trustworthy enough here. On error we write nothing (the
// user just stays un-condensed until the next pass) rather than persisting junk.

const { spawn } = require('child_process');
const os = require('os');
const fs = require('fs');
const path = require('path');
const personas = require('./personas');

// Same binary-resolution logic as lib/ai.js: the systemd --user service runs with a
// bare PATH that omits ~/.local/bin, so resolve the claude binary explicitly.
const LOCAL_CLAUDE = path.join(os.homedir(), '.local', 'bin', 'claude');
const CLAUDE_BIN = process.env.CLAUDE_BIN
  || (fs.existsSync(LOCAL_CLAUDE) ? LOCAL_CLAUDE : 'claude');
const MODEL = process.env.PERSONA_CLAUDE_MODEL || process.env.CLAUDE_MODEL || 'haiku';
const CLAUDE_TIMEOUT_MS = Number(process.env.CLAUDE_TIMEOUT_MS || 45000);

const SYS = [
  'You maintain a SHORT memory note about a Twitch viewer so a chat bot can talk to them like it actually knows them.',
  "You are given the bot's CURRENT note (may be empty) and a batch of that viewer's RECENT chat messages.",
  'Produce an UPDATED note: merge in lasting facts only — interests, running jokes, how they talk, recurring topics, their relationship to the streamer/chat. Drop one-off or trivial chatter.',
  'ONE compact paragraph, max ~45 words, third person, factual, no fluff. Do NOT copy messages verbatim. Do NOT guess location, real name, gender, or anything not clearly supported.',
  'Output ONLY the note text — no preamble, no quotes.',
].join('\n');

async function summarise(name, current, lines) {
  const user = `Viewer: ${name || '(unknown)'}\nCurrent note: ${current || '(none yet)'}\n\nRecent messages:\n${lines.map((l) => '- ' + l).join('\n')}`;
  const args = ['-p', '--model', MODEL,
    '--strict-mcp-config', '--setting-sources', '', '--output-format', 'text',
    '--system-prompt', SYS];
  const out = await new Promise((resolve, reject) => {
    const child = spawn(CLAUDE_BIN, args, { cwd: os.tmpdir(), env: process.env });
    let buf = '';
    let err = '';
    const timer = setTimeout(() => { child.kill('SIGKILL'); reject(new Error('claude timeout')); }, CLAUDE_TIMEOUT_MS);
    child.stdout.on('data', (d) => { buf += d; });
    child.stderr.on('data', (d) => { err += d; });
    child.on('error', (e) => { clearTimeout(timer); reject(e); });
    child.on('close', (code) => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error('claude exit ' + code + ': ' + err.slice(0, 200)));
      resolve(buf.trim());
    });
    child.stdin.on('error', () => {}); // ignore EPIPE if the child died early
    child.stdin.write(user);
    child.stdin.end();
  });
  // Strip any stray quotes/preamble and collapse whitespace into the one-line note.
  return out.replace(/^\s*["']|["']\s*$/g, '').replace(/\s+/g, ' ').trim();
}

// Condense up to `limit` of the users with the most new lines. Returns counts.
async function condenseOnce(limit = 10) {
  const due = personas.usersDueForCondense(limit);
  let done = 0;
  for (const u of due) {
    const lines = personas.recentLines(u.channel, u.login);
    if (!lines.length) { personas.applySummary(u.channel, u.login, u.summary || ''); continue; }
    try {
      const s = await summarise(u.name, u.summary, lines);
      if (s) { personas.applySummary(u.channel, u.login, s); done++; }
    } catch (e) {
      console.error('[personas] condense failed for', u.channel + '|' + u.login, e.message);
    }
  }
  return { due: due.length, done };
}

module.exports = { condenseOnce, summarise };
