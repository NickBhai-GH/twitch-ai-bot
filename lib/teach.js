'use strict';

// Auto-capture of facts the OWNER teaches the bot in chat (the broadcaster: "auto-capture from
// my chat"). When the broadcaster states a durable fact about a person (e.g. "alex is a friend of
// mine"), we extract {person, note} with the local model and persist it so the bot actually
// REMEMBERS it — home facts -> data/lore.json `regulars`, guest-channel facts ->
// data/guests.json `<channel>.people`. Both stores are mtime-cached by lore.js/guests.js, so a
// write hot-reloads with no restart. Owner-gated in bot.js; this module just does gate+extract+save.
// Extraction runs on Claude haiku via lib/ai.js claudeRun, was llama3.1:8b — the broadcaster
// doesn't trust the 8B for this). Two modes: passive (identity facts only, looksLikeFact-gated)
// and explicit (owner used a "make note"/"remember" trigger — captures liberally incl. his own
// stance toward a named person; see explicitTrigger).

const fs = require('fs');
const path = require('path');
const { claudeRun, looseJson } = require('./ai');

const DATA = path.join(__dirname, '..', 'data');

// Explicit "make a note" trigger. When the owner literally tells the bot to remember something,
// we ALWAYS try to capture (bypassing the looksLikeFact heuristic) and we allow the broadcaster's own
// relationship/feelings toward a person (e.g. "make note i have beef with vox"). Returns the
// payload AFTER the trigger phrase, or null if the message isn't an explicit teach command.
const TRIGGER_RE = /^\s*(?:make\s+(?:a\s+)?note(?:\s+(?:that|of|about))?|note\s+that|note\s*:|take\s+note(?:\s+that)?|jot\s+(?:this\s+)?down|remember(?:\s+that)?|keep\s+in\s+mind(?:\s+that)?)\b[\s:,-]*(.+)$/i;
function explicitTrigger(text) {
  const m = String(text || '').trim().match(TRIGGER_RE);
  const payload = m && m[1] ? m[1].trim() : '';
  return payload.length >= 3 ? payload : null;
}

// Cheap pre-filter so we don't fire an LLM call on every owner line — only on things that look
// like a factual ASSERTION about someone. Skips questions ("who is X?"), reactions, and commands.
const QUESTION_START = /^(who|what|whats|where|when|why|how|which|whos|is|are|was|were|does|do|did|can|could|should|would|will|has|have|tell|explain|name)\b/i;
function looksLikeFact(text) {
  const t = String(text || '').trim();
  if (t.length < 6 || t.length > 200) return false;
  if (t.endsWith('?')) return false;            // a question, not an assertion
  if (QUESTION_START.test(t)) return false;     // "who is X", "is X real", etc.
  if (t.startsWith('!')) return false;          // a command
  // Needs a linking/identity cue to be a "X is/was Y" style statement.
  return /\b(is|are|was|were|=|aka|named|calls?\s+(him|her|them)self|stands?\s+for)\b/i.test(t)
    || /\bis\s+(my|a|an|the)\b/i.test(t);
}

// Passive path: only durable IDENTITY facts about other people, never the owner himself.
const EXTRACT_SYSTEM = [
  "You pull durable facts about PEOPLE out of the channel owner's chat message, to save into a bot's long-term memory.",
  'Save ONLY if the message states who a specific named person is — their identity, relationship, role, or a lasting fact about them (e.g. "alex is a friend of mine", "sam is jordan best friend", "casey is my editor").',
  'Do NOT save: questions, jokes, passing reactions, insults, anything about the owner themselves, or anything not about a specific named person.',
  'When you DO save: "person" = just their name/handle (no @, no extra words). "note" = the fact, concise, in the third person, rewritten so it stands alone later (resolve "mine"/"me" to the owner name, keep other names).',
  'Respond with STRICT JSON only, no prose: {"person":"<name>","note":"<fact>"} to save, or {} to save nothing.',
].join('\n');

// Explicit path (owner used a "make note" trigger): capture more liberally, INCLUDING the owner's
// own relationship/feeling toward the named person — stored ON that person so the bot recalls it later.
const EXTRACT_SYSTEM_EXPLICIT = [
  'The channel owner just EXPLICITLY told you to remember something. Capture it into long-term memory.',
  'Identify the specific named person the note is about, and write a concise standalone note.',
  'The note may be an identity/role/relationship, OR the owner own stance/feeling/relationship toward that person (e.g. "i have beef with alex" -> person "alex", note "the owner has a running playful beef with them"; "i do not trust sam" -> person "sam", note "the owner does not trust them").',
  'Resolve first-person ("I","me","my","mine") to the owner name; keep other names as-is. Write the note in the third person so it stands alone later.',
  'Pick the single most relevant named person. If there is genuinely no specific named person, respond {}.',
  'Respond with STRICT JSON only, no prose: {"person":"<name>","note":"<fact>"} or {}.',
].join('\n');

async function extractFact(text, opts = {}) {
  try {
    const sys = opts.explicit ? EXTRACT_SYSTEM_EXPLICIT : EXTRACT_SYSTEM;
    const raw = await claudeRun([
      { role: 'system', content: sys },
      { role: 'user', content: String(text) },
    ]);
    const out = looseJson(raw);
    const person = String(out.person || '').replace(/^@/, '').trim();
    const note = String(out.note || '').trim();
    if (!person || !note || person.length > 40 || note.length < 3) return null;
    return { person, note: note.slice(0, 300) };
  } catch { return null; }
}

const norm = (s) => String(s || '').toLowerCase().replace(/^#/, '');
const nameKey = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');

function readJSON(file) { return JSON.parse(fs.readFileSync(path.join(DATA, file), 'utf8')); }
function writeJSON(file, obj) { fs.writeFileSync(path.join(DATA, file), JSON.stringify(obj, null, 2) + '\n'); }

// Upsert {name, note, login?} into an array of people. Matches an existing entry by login
// (when known) or folded name; owner's latest word wins (overwrite the note). Storing the
// resolved `login` lets the talking-to-them path (ai.findPerson) match this person by their
// real handle, not just the name the broadcaster typed. Returns the stored entry.
function upsertPerson(arr, person, note, login) {
  const key = nameKey(person);
  const lg = login ? nameKey(login) : null;
  const existing = arr.find((p) => p && ((lg && nameKey(p.login) === lg) || nameKey(p.name) === key));
  if (existing) { existing.note = note; if (login && !existing.login) existing.login = login; return existing; }
  const entry = login ? { name: person, login, note } : { name: person, note };
  arr.push(entry);
  return entry;
}

// Persist a taught fact. isHome -> lore.json regulars; guest -> guests.json[channel].people.
// Returns { name, note, where } or null on failure.
function remember(isHome, channel, person, note) {
  // Resolve the typed name to a real chatter login on this channel so the saved entry attaches
  // to their handle (best-effort; null if they've never been seen in chat).
  let login = null;
  try { login = require('./personas').resolveLogin(channel, person); } catch { /* personas optional */ }
  try {
    if (isHome) {
      const lore = readJSON('lore.json');
      if (!Array.isArray(lore.regulars)) lore.regulars = [];
      const e = upsertPerson(lore.regulars, person, note, login);
      writeJSON('lore.json', lore);
      return { name: e.name, note: e.note, where: 'home lore' };
    }
    const ch = norm(channel);
    const guests = readJSON('guests.json');
    if (!guests[ch] || typeof guests[ch] !== 'object') guests[ch] = {};
    if (!Array.isArray(guests[ch].people)) guests[ch].people = [];
    const e = upsertPerson(guests[ch].people, person, note, login);
    writeJSON('guests.json', guests);
    return { name: e.name, note: e.note, where: ch + ' people' };
  } catch (err) {
    console.error('[teach] save failed:', err.message);
    return null;
  }
}

module.exports = { looksLikeFact, explicitTrigger, extractFact, remember };
