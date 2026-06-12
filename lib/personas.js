'use strict';

// Persona DB: a per-(channel, login) memory that GROWS over time, so the bot's
// @mention replies feel like it actually knows each regular. This AUGMENTS the
// existing lore.regular()/regulars.js system — it does not replace it.
//
// Storage: SQLite (better-sqlite3, synchronous) at data/personas.db. Chosen over
// the JSON stores because we want indexed per-user lookups + a raw-line buffer
// that a background pass periodically CONDENSES into a short summary via the LLM.
//
// SAFETY: feature-flagged by ENABLE_PERSONAS. bot.js/ai.js only call into here
// when that env flag is truthy, so with the flag off the bot behaves exactly as
// before and this module's DB is never even opened.

const path = require('path');
const fs = require('fs');

// Tunables (env-overridable).
const DB_PATH = process.env.PERSONA_DB || path.join(__dirname, '..', 'data', 'personas.db');
const CONDENSE_AFTER = Number(process.env.PERSONA_CONDENSE_AFTER || 20); // new raw lines before re-summarising
const MAX_SUMMARY = Number(process.env.PERSONA_MAX_SUMMARY || 280);      // keep injected blurb SHORT (CPU cost)
const KEEP_RAW = Number(process.env.PERSONA_KEEP_RAW || 40);             // raw lines retained per user

let db = null;

function init() {
  if (db) return db;
  const Database = require('better-sqlite3'); // required lazily so flag-off never loads native bindings
  fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });
  db = new Database(DB_PATH);
  db.pragma('journal_mode = WAL');
  // busy_timeout is REQUIRED: the bot process and the background condenser worker both open
  // this DB; without it a concurrent write throws SQLITE_BUSY and hung the bot on the laptop.
  db.pragma('busy_timeout = 5000');
  db.exec(`
    CREATE TABLE IF NOT EXISTS personas (
      channel    TEXT NOT NULL,
      login      TEXT NOT NULL,
      name       TEXT,
      summary    TEXT DEFAULT '',
      topics     TEXT DEFAULT '',
      msg_count  INTEGER DEFAULT 0,
      raw_since_condense INTEGER DEFAULT 0,
      first_seen TEXT,
      last_seen  TEXT,
      updated_at TEXT,
      PRIMARY KEY (channel, login)
    );
    CREATE TABLE IF NOT EXISTS persona_lines (
      id      INTEGER PRIMARY KEY AUTOINCREMENT,
      channel TEXT NOT NULL,
      login   TEXT NOT NULL,
      ts      TEXT,
      text    TEXT
    );
    CREATE INDEX IF NOT EXISTS idx_lines_user ON persona_lines(channel, login, id);
  `);
  return db;
}

const norm = (s) => String(s || '').toLowerCase().replace(/^#/, '');
const now = () => new Date().toISOString();

// Record a clean chat line for a user. Cheap: one upsert + one insert. The actual
// LLM summarisation happens later in condense(), not here.
function note(channel, login, name, text) {
  const d = init();
  const ch = norm(channel), lg = norm(login);
  if (!ch || !lg || !text) return;
  const t = now();
  d.prepare(`
    INSERT INTO personas (channel, login, name, msg_count, raw_since_condense, first_seen, last_seen, updated_at)
    VALUES (@ch, @lg, @name, 1, 1, @t, @t, @t)
    ON CONFLICT(channel, login) DO UPDATE SET
      name = COALESCE(excluded.name, personas.name),
      msg_count = personas.msg_count + 1,
      raw_since_condense = personas.raw_since_condense + 1,
      last_seen = @t
  `).run({ ch, lg, name: name || null, t });
  d.prepare('INSERT INTO persona_lines (channel, login, ts, text) VALUES (?,?,?,?)')
    .run(ch, lg, t, String(text).slice(0, 400));
}

// Return the short persona blurb to inject into a prompt, or '' if none yet.
function summaryLine(channel, login) {
  const d = init();
  const row = d.prepare('SELECT summary FROM personas WHERE channel=? AND login=?').get(norm(channel), norm(login));
  return row && row.summary ? String(row.summary).slice(0, MAX_SUMMARY) : '';
}

function get(channel, login) {
  const d = init();
  return d.prepare('SELECT * FROM personas WHERE channel=? AND login=?').get(norm(channel), norm(login)) || null;
}

// Resolve a typed name/handle to a real chatter login on this channel (exact login first,
// then folded display-name match). Used by the teach feature so "make note Vox …" attaches to
// her actual login. Returns the login string, or null if no known chatter matches.
const fold = (s) => String(s || '').toLowerCase().replace(/^@/, '').replace(/[^a-z0-9]/g, '');
function resolveLogin(channel, nameOrLogin) {
  const d = init();
  const ch = norm(channel);
  const key = fold(nameOrLogin);
  if (!key) return null;
  const byLogin = d.prepare('SELECT login FROM personas WHERE channel=? AND login=?').get(ch, key);
  if (byLogin) return byLogin.login;
  const rows = d.prepare("SELECT login, name FROM personas WHERE channel=?").all(ch);
  const exact = rows.find((r) => fold(r.name) === key);
  if (exact) return exact.login;
  // Partial-nickname fallback (e.g. "vox" -> voxkmusic): only when the key is a prefix of
  // exactly ONE known chatter's login or folded name — unique match, so no wrong-person risk.
  if (key.length >= 3) {
    const pre = rows.filter((r) => fold(r.login).startsWith(key) || fold(r.name).startsWith(key));
    if (pre.length === 1) return pre[0].login;
  }
  return null;
}

// Leet-fold a token so "h4r4mb0" and "harambo" collapse to the same key — lets
// "who is H4R4MBO" resolve to login h4r4mbo even when typed without the digits.
const deLeet = (s) => String(s).replace(/4/g, 'a').replace(/1/g, 'i').replace(/0/g, 'o')
  .replace(/3/g, 'e').replace(/5/g, 's').replace(/7/g, 't').replace(/8/g, 'b');

// Resolve any PROFILED chatter the given text refers to (by login or display name),
// so the bot can answer "who is X" about a third party — not just the speaker. Returns
// up to `max` {name, summary}. Only matches users that already have a summary, so an
// unknown name yields nothing (and the bot correctly says it does not know them).
function mentionedProfiles(channel, text, opts = {}) {
  const d = init();
  const ch = norm(channel);
  const exclude = opts.excludeLogin ? norm(opts.excludeLogin) : null;
  const max = opts.max || 3;
  const tokens = new Set();
  for (const m of String(text || '').toLowerCase().matchAll(/[a-z0-9_]{3,}/g)) tokens.add(m[0]);
  if (!tokens.size) return [];
  const deLeetTokens = new Set([...tokens].map(deLeet));
  const rows = d.prepare("SELECT login, name, summary FROM personas WHERE channel=? AND summary<>''").all(ch);
  const out = [];
  for (const r of rows) {
    if (r.login === exclude) continue;                 // the asker's own profile is injected separately
    const nm = (r.name || '').toLowerCase();
    const hit = tokens.has(r.login)                    // exact login, e.g. "h4r4mbo"
      || deLeetTokens.has(deLeet(r.login))             // leet-folded, e.g. "harambo" -> h4r4mbo
      || (nm.length >= 3 && tokens.has(nm));           // display name as a whole token
    if (hit) {
      out.push({ name: r.name || r.login, summary: r.summary });
      if (out.length >= max) break;
    }
  }
  return out;
}

// Users with enough new raw lines to be worth re-summarising.
function usersDueForCondense(limit = 5) {
  const d = init();
  return d.prepare('SELECT channel, login, name, summary FROM personas WHERE raw_since_condense >= ? ORDER BY raw_since_condense DESC LIMIT ?')
    .all(CONDENSE_AFTER, limit);
}

function recentLines(channel, login, n = KEEP_RAW) {
  const d = init();
  return d.prepare('SELECT text FROM persona_lines WHERE channel=? AND login=? ORDER BY id DESC LIMIT ?')
    .all(norm(channel), norm(login), n).map((r) => r.text).reverse();
}

// Store a freshly condensed summary, reset the counter, and prune old raw lines.
function applySummary(channel, login, summary, topics) {
  const d = init();
  const ch = norm(channel), lg = norm(login);
  d.prepare('UPDATE personas SET summary=?, topics=COALESCE(?,topics), raw_since_condense=0, updated_at=? WHERE channel=? AND login=?')
    .run(String(summary || '').slice(0, MAX_SUMMARY), topics || null, now(), ch, lg);
  // keep only the newest KEEP_RAW lines for this user
  d.prepare(`DELETE FROM persona_lines WHERE channel=? AND login=? AND id NOT IN
             (SELECT id FROM persona_lines WHERE channel=? AND login=? ORDER BY id DESC LIMIT ?)`)
    .run(ch, lg, ch, lg, KEEP_RAW);
}

// Directly upsert a known summary (used by the seed script).
function seed(channel, login, name, summary, msgCount, lastSeen) {
  const d = init();
  const ch = norm(channel), lg = norm(login), t = now();
  d.prepare(`
    INSERT INTO personas (channel, login, name, summary, msg_count, raw_since_condense, first_seen, last_seen, updated_at)
    VALUES (@ch,@lg,@name,@summary,@mc,0,@ls,@ls,@t)
    ON CONFLICT(channel, login) DO UPDATE SET
      name=COALESCE(excluded.name, personas.name),
      summary=CASE WHEN excluded.summary <> '' THEN excluded.summary ELSE personas.summary END,
      msg_count=MAX(personas.msg_count, excluded.msg_count)
  `).run({ ch, lg, name: name || null, summary: String(summary || '').slice(0, MAX_SUMMARY), mc: msgCount || 0, ls: lastSeen || t, t });
}

function stats() {
  const d = init();
  const total = d.prepare('SELECT COUNT(*) c FROM personas').get().c;
  const withSummary = d.prepare("SELECT COUNT(*) c FROM personas WHERE summary <> ''").get().c;
  const lines = d.prepare('SELECT COUNT(*) c FROM persona_lines').get().c;
  return { total, withSummary, lines };
}

module.exports = {
  note, summaryLine, get, mentionedProfiles, resolveLogin, usersDueForCondense, recentLines, applySummary, seed, stats,
  CONDENSE_AFTER, MAX_SUMMARY,
};
