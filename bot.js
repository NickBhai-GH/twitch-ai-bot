'use strict';

require('dotenv').config();
// Node 20 (laptop) has no global WebSocket; Bazzite's Node 22 does. eventsub.js uses the WHATWG
// WebSocket API (addEventListener + ev.data), which the `ws` package is compatible with — polyfill
// it so the bot runs on the laptop too. No-op where WebSocket is already a global.
if (typeof globalThis.WebSocket === 'undefined') { try { globalThis.WebSocket = require('ws'); } catch (e) { console.error('[ws] WebSocket polyfill unavailable:', e.message); } }
const fs = require('fs');
const tmi = require('tmi.js');

const twitch = require('./lib/twitch');
const perms = require('./lib/permissions');
const moderation = require('./lib/moderation');
const commands = require('./lib/commands');
const timers = require('./lib/timers');
const ai = require('./lib/ai');
const overlay = require('./lib/overlay-client');
const tts = require('./lib/tts');
const nowplaying = require('./lib/nowplaying');
const chatlog = require('./lib/chatlog');
const greetings = require('./lib/greetings');
const alertpause = require('./lib/alertpause');
const eventsub = require('./lib/eventsub');
const guests = require('./lib/guests');
const regulars = require('./lib/regulars');
const livecontext = require('./lib/livecontext');
const translate = require('./lib/translate');
const scene = require('./lib/scene');
const teach = require('./lib/teach');
const social = require('./lib/social');
const targets = require('./lib/targets');

// ---------- Config ----------
const cfg = {
  username: (process.env.TWITCH_USERNAME || '').toLowerCase().trim(),
  oauth: (process.env.TWITCH_OAUTH || '').trim(),
  channel: (process.env.TWITCH_CHANNEL || '').toLowerCase().replace(/^#/, '').trim(),
  // Friends' channels the bot joins as a converse-only guest (AI @mention replies,
  // neutral persona, no moderation/commands/voice/overlay). Comma-separated logins.
  guestChannels: (process.env.TWITCH_GUEST_CHANNELS || '').split(',').map((s) => s.toLowerCase().replace(/^#/, '').trim()).filter(Boolean),
  aliases: (process.env.BOT_ALIASES || '').split(',').map((s) => s.toLowerCase().trim()).filter(Boolean),
  cooldownSec: Number(process.env.COOLDOWN_SECONDS || 8),
  maxReplyChars: Number(process.env.MAX_REPLY_CHARS || 440),
  maxQuestionChars: Number(process.env.MAX_QUESTION_CHARS || 400),
  enableOverlay: process.env.ENABLE_OVERLAY !== 'false',
  enableVoice: process.env.ENABLE_VOICE !== 'false',
  // Spoken alerts (Virtual Nick reads follows/subs/cheers/raids aloud on the overlay).
  // Needs overlay + voice. Set ENABLE_VOICE_ALERTS=false to silence them independently.
  enableVoiceAlerts: process.env.ENABLE_VOICE_ALERTS !== 'false',
  overlayPort: Number(process.env.OVERLAY_PORT || 4747),
};
const greetingsEnabled = process.env.ENABLE_GREETINGS !== 'false';
// Auto-translate foreign-script chat (Cyrillic, Arabic, CJK, Hangul, Indic, etc.) to English
// on moderated channels. Romanized text (Hinglish) is NOT touched. Toggle ENABLE_AUTO_TRANSLATE=false.
const autoTranslateEnabled = process.env.ENABLE_AUTO_TRANSLATE !== 'false';
const triggers = [cfg.username, ...cfg.aliases].filter(Boolean);
// Proactive snarky clapback at obvious troll bait (not bannable). On by default; set
// SNARK_CLAPBACK=false to silence it. Only fires on non-immune, non-regular, non-trusted users.
const snarkEnabled = process.env.SNARK_CLAPBACK !== 'false';
// Proactive snark is suppressed entirely on PROTECT-mode channels (#nickbhai): the Hinglish
// false-positive snarks at innocent viewers were the whole problem we're fixing (2026-06-09).
function snarkOn(channel) { return snarkEnabled && moderation.modeFor(channel) !== 'protect'; }
// Hard gate before any proactive snark: the 8B bait detector over-fires on benign lines (it
// snarked "byebyee goodnighttt!" and an emote on Kaze's stream). Never snark farewells/greetings,
// short reactions, gratitude, or emote-only/too-short messages, regardless of the model's label.
// De-elongates ("goodnighttt"->"goodnight") + tokenizes so concatenation/stretching can't dodge
// it. Deliberately errs toward NOT snarking (a missed snark is harmless; snarking a nice viewer isn't).
// Farewells / greetings / thanks — strong benign signal, skip if they appear ANYWHERE.
const SNARK_FAREWELL = new Set(['bye', 'byebye', 'goodbye', 'goodnight', 'gnight', 'nighty', 'goodmorning', 'goodday', 'gn', 'gm', 'cya', 'seeya', 'seeyou', 'ttyl', 'brb', 'welcomeback', 'hello', 'helo', 'hi', 'hii', 'hey', 'heya', 'yo', 'sup', 'thanks', 'thankyou', 'thx', 'tysm']);
// Laughs / acks / reactions — only benign when they're basically the WHOLE short message.
const SNARK_REACTION = new Set(['gg', 'wp', 'glhf', 'lol', 'lmao', 'lmfao', 'rofl', 'haha', 'hehe', 'ty', 'nice', 'cool', 'ok', 'okay', 'yep', 'yup', 'same', 'mood', 'based', 'sheesh', 'bruh', 'oof', 'pog', 'wb']);
function snarkWorthy(text) {
  const t = String(text || '').trim();
  if (t.replace(/[^a-z0-9]/gi, '').length < 10) return false; // emote-only / too short to be real bait
  const toks = t.toLowerCase().replace(/(.)\1{2,}/g, '$1').split(/[^a-z]+/).filter(Boolean); // de-elongate + tokenize
  for (const tok of toks) {
    for (const stem of SNARK_FAREWELL) {
      if (tok === stem || (stem.length >= 3 && tok.startsWith(stem))) return false; // farewell/greeting anywhere
    }
  }
  if (toks.length <= 3 && toks.some((tok) => SNARK_REACTION.has(tok))) return false; // short pure reaction
  // A lone word — almost always an emote (incl. a 7TV/BTTV emote not in our safe-word set, e.g. on
  // a guest channel whose emotes we don't load) or a single token, never a crafted provocation.
  // Real troll bait is a phrase, not one concatenated word like "FeelsWeakMan". Slurs go through
  // the toxic / word-list path, not snark, so this never lets a bannable single word slide.
  if (toks.length <= 1) return false;
  // Repetitive chant / copypasta (e.g. a raid chant "X Raid X Raid X Raid", or "lets go lets go
  // lets go"): friendly hype or low-effort noise, NOT a clever provocation. Snarking it punishes a
  // welcoming raid. If a handful of distinct tokens tile a long message, treat it as a chant.
  if (toks.length >= 3 && new Set(toks).size * 3 <= toks.length) return false;
  return true;
}
// Raid-hype grace: a raid dumps a flood of chant/copypasta that the 8B bait detector mislabels as
// troll bait. Record every raid (even on guest channels, where the greet/shoutout path is skipped)
// and stay silent in that channel for a few minutes so a welcome never gets clapped back at.
const RAID_GRACE_MS = 3 * 60 * 1000;
const recentRaid = new Map(); // norm(channel) -> ts of last raid
function inRaidGrace(ch) { const t = recentRaid.get(ch); return t != null && (Date.now() - t) < RAID_GRACE_MS; }
// "Be VERY sure" (Nick 2026-06-05): proactive snark may ONLY clap back at a genuine STRANGER — a
// free viewer with no standing and barely any history here. Anyone we already know (sub/VIP/mod,
// trusted, lenient, an established regular, or just someone we've seen say a few normal things) is
// NEVER snarked, however their joke reads. EVERY snark FP on Ana's stream hit a known chatter
// (n=16..348 clean msgs); a real troll arrives at n≈0. This standing lock is the primary guard;
// the wholesomeness verify (ai.verifySnark) is the backup for the rare actual stranger.
const SNARK_STRANGER_MAXHIST = Number(process.env.SNARK_STRANGER_MAXHIST || 5);
function snarkStranger(channel, login, level) {
  if (level > perms.LEVELS.everyone) return false;                       // sub/VIP/mod = known
  if (moderation.isTrusted(login) || moderation.isLenient(login)) return false;
  if (regulars.isRegular(norm(channel), login)) return false;
  const st = regulars.stats(norm(channel), login);
  if (st && st.n >= SNARK_STRANGER_MAXHIST) return false;                // already seen them be normal
  return true;                                                           // brand-new / near-zero-history outsider
}
// Platform/channel bots — never moderated or learned from (they post the channel's own links/
// announcements and aren't people). Extend via KNOWN_BOTS_EXTRA (comma logins) in .env.
const KNOWN_BOTS = new Set([
  'streamelements', 'nightbot', 'fossabot', 'moobot', 'wizebot', 'streamlabs', 'soundalerts',
  'sery_bot', 'commanderroot', 'streamlootsbot', 'kofistreambot', 'tangiabot', 'pretzelrocks',
  ...(process.env.KNOWN_BOTS_EXTRA || '').split(',').map((s) => s.toLowerCase().trim()).filter(Boolean),
]);

function fail(m) { console.error('\n[config error] ' + m + '\n'); process.exit(1); }
if (!cfg.username) fail('TWITCH_USERNAME is empty.');
if (!/^oauth:\S+/.test(cfg.oauth)) fail('TWITCH_OAUTH must start with "oauth:".');
if (!cfg.channel) fail('TWITCH_CHANNEL is empty.');

// All channels to join = home + guests (deduped). isHome() decides whether the full
// feature set (moderation, commands, greetings, voice, overlay, lore) applies or
// whether it's a converse-only guest channel.
const norm = (c) => String(c).toLowerCase().replace(/^#/, '');
// Guest channels = those listed in TWITCH_GUEST_CHANNELS plus any keyed in data/guests.json.
const guestChannels = [...new Set([...cfg.guestChannels, ...guests.logins()])];
const allChannels = [...new Set([cfg.channel, ...guestChannels])];
const isHome = (channel) => norm(channel) === cfg.channel;

// ---------- AI @mention helpers ----------
const aiCooldown = new Map();
function aiOnCooldown(user) {
  const last = aiCooldown.get(user) || 0;
  if (Date.now() - last < cfg.cooldownSec * 1000) return true;
  aiCooldown.set(user, Date.now());
  return false;
}
// Optional CHANNEL-WIDE conversational cooldown (e.g. Kaze: aiCooldownSec=15 in guests.json):
// the bot answers @mention chat at most once per N seconds in that channel, to throttle the
// back-and-forth. Applies ONLY to chat replies — moderation/boomerang ignores it.
const aiChannelCooldown = new Map();
function aiChannelOnCooldown(channel) {
  const sec = (guests.get(norm(channel)) || {}).aiCooldownSec || 0;
  if (!sec) return false;
  const last = aiChannelCooldown.get(norm(channel)) || 0;
  if (Date.now() - last < sec * 1000) return true;
  aiChannelCooldown.set(norm(channel), Date.now());
  return false;
}
// Light, varied greeting for an emote-only / contentless @mention — always addresses the
// REAL sender by name so the bot never hallucinates someone else's name into the reply.
const GREETINGS = [
  (n) => `hey ${n}! what's up?`,
  (n) => `yo ${n} — you rang?`,
  (n) => `'sup ${n}? whatcha need?`,
  (n) => `hi ${n}! ask me anything.`,
  (n) => `${n}! I'm here — what's good?`,
];
let greetIdx = 0;
function pickGreeting(name) { const g = GREETINGS[greetIdx % GREETINGS.length]; greetIdx++; return g(name); }
function extractMention(message) {
  const lower = message.toLowerCase();
  if (!triggers.some((t) => lower.includes('@' + t))) return null;
  let q = message;
  for (const t of triggers) q = q.replace(new RegExp('@' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '');
  return q.replace(/\s+/g, ' ').trim();
}

// ---------- Connect ----------
const client = new tmi.Client({
  options: { debug: false },
  connection: { reconnect: true, secure: true },
  identity: { username: cfg.username, password: cfg.oauth },
  channels: allChannels,
});
// Per-channel timestamp of the bot's last utterance (ANY message: reply, snark, command,
// greeting, chime) — the ambient scheduler uses it to never talk over itself.
const lastBotSpeak = new Map();
const sendTo = (channel, msg) => {
  lastBotSpeak.set(norm(channel), Date.now());
  return client.say(channel, msg).catch((e) => console.error('[say]', e.message));
};
// Home-channel sender (timers, greetings, mod announcements all post to the home channel).
const say = (msg) => sendTo(cfg.channel, msg);

// ---------- Local alert endpoint (IRL stream guardian) ----------
// A tiny LOOPBACK-ONLY HTTP server so the failover watchdog + the `irl-stream-guardian`
// Claude skill can post a status line to #nickbhai chat (Nick/wife watch chat on the
// phone while away from the PC). Loopback-bound = no external exposure; mirrors the
// no-auth pattern of the overlay /emit endpoint. POST /alert {text[,prefix]} -> say().
const alertHttp = require('http');
const alertPort = Number(process.env.ALERT_PORT || 4748);
let lastAlert = { text: '', at: 0 };
function readBody(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (d) => { b += d; if (b.length > 1e5) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}
const alertServer = alertHttp.createServer(async (req, res) => {
  const p = (req.url || '/').split('?')[0];
  // Health probe: lets the watchdog/skill confirm the bot is up AND connected to IRC.
  if (p === '/health') {
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, connected: client.readyState() === 'OPEN', channel: cfg.channel }));
  }
  if (p === '/alert' && req.method === 'POST') {
    const b = await readBody(req);
    let text = String(b.text || '').replace(/[\r\n]+/g, ' ').trim();
    if (!text) { res.writeHead(400, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: 'empty text' })); }
    if (b.prefix) text = String(b.prefix).trim() + ' ' + text;
    // Twitch rejects an identical message within ~30s; append an unobtrusive clock so
    // back-to-back guardian alerts (e.g. flip then recover) are never silently dropped.
    if (text === lastAlert.text && Date.now() - lastAlert.at < 35000) {
      const t = new Date().toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', second: '2-digit' });
      text = text + ' (' + t + ')';
    }
    text = text.slice(0, 480); // Twitch hard limit is 500; leave headroom.
    if (client.readyState() !== 'OPEN') {
      res.writeHead(503, { 'Content-Type': 'application/json' });
      return res.end(JSON.stringify({ ok: false, error: 'irc not connected' }));
    }
    say(text);
    lastAlert = { text, at: Date.now() };
    console.log('[alert-endpoint] posted to #' + cfg.channel + ': ' + text);
    res.writeHead(200, { 'Content-Type': 'application/json' });
    return res.end(JSON.stringify({ ok: true, posted: text }));
  }
  res.writeHead(404); res.end('not found');
});
alertServer.on('error', (e) => console.error('[alert-endpoint] server error:', e.message));
alertServer.listen(alertPort, '127.0.0.1', () => console.log('[alert-endpoint] guardian alert endpoint on http://127.0.0.1:' + alertPort + ' (POST /alert)'));

// ---------- IRL guardian command bridge (chat -> terminal Claude) ----------
// When the broadcaster (or a configured operator) types "!g <text>" / "!guardian <text>"
// in #nickbhai from the road, append it to an inbox file that the looping
// irl-stream-guardian Claude polls + acts on. INBOUND counterpart to /alert (outbound).
// Operator-gated so random viewers can't drive Claude. GUARDIAN_OPERATORS = extra logins.
const GUARDIAN_INBOX = process.env.GUARDIAN_INBOX || ((process.env.HOME || '.') + '/stream-tools/guardian-inbox.jsonl');
const guardianOps = new Set((process.env.GUARDIAN_OPERATORS || '').split(',').map((s) => s.toLowerCase().trim()).filter(Boolean));
const isGuardianOperator = (login) => login === cfg.channel || guardianOps.has(login);
const GUARDIAN_CMD_RE = /^!(?:g|guardian)(?:\s|$)/i;
function appendGuardianInbox(user, text) {
  const line = JSON.stringify({ ts: Date.now(), iso: new Date().toISOString(), user, text }) + '\n';
  fs.appendFile(GUARDIAN_INBOX, line, (e) => { if (e) console.error('[guardian] inbox write failed:', e.message); });
}

// ---------- Moderation enforcement ----------
let canBan = false; // moderator:manage:banned_users
let canDelete = false; // moderator:manage:chat_messages

async function enforce(decision, tags, channel, message) {
  const login = tags.username;
  const userId = tags['user-id'];
  const msgId = tags.id;
  const { action, duration, reason } = decision;
  const home = isHome(channel);
  const bid = await twitch.channelId(channel); // target THIS channel, not just home
  const where = home ? '' : ` [#${norm(channel)}]`; // friends' channels: act + log, stay quiet in their chat
  const txt = message ? ` | "${String(message).slice(0, 100)}"` : ''; // log WHAT was actioned, for review

  if (action === 'delete') {
    if (canDelete) { try { await twitch.deleteMessage(msgId, bid); } catch (e) { console.error('[mod]', e.message); } }
    console.log(`[mod]${where} delete ${login}: ${reason}${txt}${canDelete ? '' : ' (NO SCOPE - logged only)'}`);
    return;
  }
  if (action === 'timeout') {
    if (canBan) { try { await twitch.timeout(userId, duration, reason, bid); } catch (e) { console.error('[mod]', e.message); } }
    if (home) {
      say(`@${login} timed out ${duration}s — ${reason}`);
      if (cfg.enableOverlay) overlay.broadcast({ type: 'toast', label: 'TIMEOUT', text: `${login} (${duration}s) — ${reason}` });
    }
    console.log(`[mod]${where} timeout ${login} ${duration}s: ${reason}${txt}${canBan ? '' : ' (NO SCOPE - logged only)'}`);
    return;
  }
  if (action === 'ban') {
    if (canBan) { try { await twitch.ban(userId, reason, bid); } catch (e) { console.error('[mod]', e.message); } }
    if (home) {
      say(`@${login} banned — ${reason}`);
      if (cfg.enableOverlay) overlay.broadcast({ type: 'toast', label: 'BANNED', text: `${login} — ${reason}` });
    }
    console.log(`[mod]${where} ban ${login}: ${reason}${txt}${canBan ? '' : ' (NO SCOPE - logged only)'}`);
  }
}

// Background AI moderation, throttled to one judge at a time to protect the GPU.
let judgeBusy = false;
function maybeAIJudge(message, tags, level, channel) {
  const f = moderation.filtersFor(norm(channel));
  // Run the judge if EITHER the toxicity backstop is on OR snark is on (snark-only channels like
  // Ana/Kaze keep the judge for bait→clapback but never act on its toxic verdict — see below).
  if ((!f.aiModeration.enabled && !snarkEnabled) || judgeBusy) return;
  const login = (tags.username || '').toLowerCase();
  // Skip mods/broadcaster, trusted, lenient, AND established regulars — the 8B judge
  // false-positives (especially on Hinglish), so it must never touch users with standing.
  if (level >= f.immunityLevel || moderation.isTrusted(login) || moderation.isLenient(login) || regulars.isRegular(norm(channel), login)) return;
  const clean = moderation.cleanText(message, tags);
  if (clean.length < f.aiModeration.minLength) return; // mostly emotes / too short to judge
  judgeBusy = true;
  // Give the backstop judge recent-chat context too, so it rules by the conversation (fixes
  // out-of-context FPs like "glorified slave" / Hinglish banter), not a single line.
  ai.judge(clean, { suspect: moderation.isSuspect(login), context: recentContext(channel), streamer: streamerDesc(channel) })
    .then((v) => {
      // Do NOT markSuspect here: the AI judge is too unreliable to escalate someone to
      // strict mode — that caused a false-positive cascade that silenced a regular. Only
      // the precise layers (slur username / slur word list) flag suspects.
      if (v.toxic && f.aiModeration.enabled) {
        // Toxicity backstop — ONLY acts where aiModeration is enabled (home). On snark-only
        // channels (Ana/Kaze) a toxic verdict is intentionally ignored (no deletes/timeouts).
        // Log what the AI flagged (with the text) so false positives are reviewable later.
        chatlog.log({ type: 'ai-mod', channel: norm(channel), user: login, text: clean, reason: v.reason, action: f.aiModeration.action });
        applyDecision({ action: f.aiModeration.action, duration: f.aiModeration.duration, reason: 'AI: ' + v.reason, tier: 'soft' }, tags, channel, message);
      } else if (!v.toxic && v.bait && snarkOn(channel)
          && snarkWorthy(clean) // hard gate: no snarking farewells/greetings/reactions/emotes
          && snarkStranger(channel, login, level) // standing lock: ONLY a true stranger, never anyone we know
          // Never snark a foreign-script line: the 8B can't reliably tell pasted song lyrics
          // (Devanagari/Kannada/Tamil) from real bait, and such lines go to auto-translate —
          // snarking them too would double-respond to one message. Translate path owns them.
          && !translate.looksForeign(clean)
          && !aiOnCooldown('snark:' + norm(channel) + ':' + login)
          && !aiChannelOnCooldown(norm(channel))
          && !inRaidGrace(norm(channel))) {
        // bait is only a MAYBE — a focused second pass must CONFIRM genuinely-hostile, not
        // wholesome/banter/ambiguous, before clapping back. NO mod action. Detached promise so it
        // never holds judgeBusy / blocks the next judge call.
        ai.verifySnark(clean, { context: recentContext(channel) })
          .then((confirmed) => {
            if (!confirmed) { console.log(`[snark] skipped (not clearly troll): ${login} "${clean.slice(0, 50)}"`); return; }
            return ai.snark(clean, { context: recentContext(channel) }).then((s) => {
              const reply = ai.tidy(s, cfg.maxReplyChars);
              if (!reply) return;
              sendTo(channel, `@${tags.username} ${reply}`);
              chatlog.log({ type: 'snark', channel: norm(channel), user: login, text: clean, reply });
              console.log(`[snark] [#${norm(channel)}] ${login}: "${clean.slice(0, 60)}" -> ${reply}`);
            });
          })
          .catch((e) => console.error('[snark]', e.message));
      }
    })
    .catch(() => {})
    .finally(() => { judgeBusy = false; });
}

// Rolling per-channel buffer of recent lines, so the AI judge can see CONTEXT (who said what
// to whom) when ruling on a context-dependent slur. Kept tiny + in-memory.
const recent = new Map(); // norm(channel) -> [{ id, user, text, ts }]
// Larger buffer (was 8) so DEFERRED judging can see the chat BEFORE *and* AFTER a held line.
const RECENT_MAX = Number(process.env.RECENT_MAX || 40);
let recentSeq = 0;
function noteRecent(channel, user, text) {
  const k = norm(channel);
  const arr = recent.get(k) || [];
  const id = ++recentSeq;
  arr.push({ id, user, text, ts: Date.now() });
  while (arr.length > RECENT_MAX) arr.shift();
  recent.set(k, arr);
  return id;
}
function recentContext(channel) {
  const arr = recent.get(norm(channel)) || [];
  // Mark the last line (the one being judged) with ">>".
  return arr.map((m, i) => (i === arr.length - 1 ? '>> ' : '   ') + m.user + ': ' + m.text).join('\n');
}
// Context window AROUND a specific (held) message id — lines before AND after it — so the
// deferred judge reads a line in full conversational context. Marks the target with ">>".
function windowContext(channel, msgId, before = 14, after = 10) {
  const arr = recent.get(norm(channel)) || [];
  const idx = arr.findIndex((m) => m.id === msgId);
  if (idx < 0) return '';
  const slice = arr.slice(Math.max(0, idx - before), Math.min(arr.length, idx + after + 1));
  return slice.map((m) => (m.id === msgId ? '>> ' : '   ') + m.user + ': ' + m.text).join('\n');
}
// Last N lines as plain "user: text" strings, for the scene inferencer.
function recentLines(channel, n = 20) {
  const arr = recent.get(norm(channel)) || [];
  return arr.slice(-n).map((m) => m.user + ': ' + m.text);
}

// ---- Ambient chime-ins (AMBIENT_CHIMES) -----------------------------------------------------
// Occasionally drop ONE short, in-character line into an ACTIVE-but-lulled chat, like a regular.
// NOT a reply, NOT moderation. Heavily gated so it can never spam: opt-in flag, channel allowlist,
// requires fresh activity, waits for a brief lull (won't talk over a fast exchange), a long
// per-channel cooldown since the bot LAST said anything, and a probability roll. The model itself
// also answers PASS most of the time (ai.ambient), so this is the outer safety, not the only one.
const ambientEnabled = process.env.AMBIENT_CHIMES === '1';
const ambientChannels = (process.env.AMBIENT_CHANNELS || '').split(',').map((s) => norm(s.trim())).filter(Boolean);
const AMBIENT_CHECK_MS = Number(process.env.AMBIENT_CHECK_SEC || 45) * 1000;
const AMBIENT_GAP_MS = Number(process.env.AMBIENT_MIN_GAP_SEC || 360) * 1000;   // min since bot last spoke
const AMBIENT_MIN_MSGS = Number(process.env.AMBIENT_MIN_MSGS || 6);             // fresh msgs (last 3min) needed
const AMBIENT_LULL_MS = Number(process.env.AMBIENT_LULL_SEC || 12) * 1000;      // brief gap so we don't interrupt
const AMBIENT_DEAD_MS = Number(process.env.AMBIENT_DEAD_SEC || 240) * 1000;     // chat older than this = dead, skip
const AMBIENT_CHANCE = Number(process.env.AMBIENT_CHANCE || 0.5);
let ambientBusy = false;

async function ambientTick() {
  if (!ambientEnabled || ambientBusy) return;
  const t = Date.now();
  for (const ch of ambientChannels) {
    const arr = recent.get(ch) || [];
    if (arr.length < AMBIENT_MIN_MSGS) continue;
    const last = arr[arr.length - 1];
    const sinceLast = t - last.ts;
    if (sinceLast < AMBIENT_LULL_MS || sinceLast > AMBIENT_DEAD_MS) continue;     // need a lull, but not a dead chat
    if (arr.filter((m) => t - m.ts < 180000).length < AMBIENT_MIN_MSGS) continue; // need recent activity
    if (t - (lastBotSpeak.get(ch) || 0) < AMBIENT_GAP_MS) continue;              // bot spoke too recently
    if (norm(last.user) === cfg.username) continue;                              // don't chime after itself
    if (Math.random() > AMBIENT_CHANCE) continue;
    ambientBusy = true;
    try {
      const meta = guests.get(ch) || {};
      const line = ai.tidy(await ai.ambient({ meta, context: recentLines('#' + ch, 16).join('\n'), scene: scene.get(ch) }), cfg.maxReplyChars);
      if (line) {
        sendTo('#' + ch, line);   // sendTo stamps lastBotSpeak, so the cooldown restarts
        chatlog.log({ type: 'ambient', channel: ch, text: line });
        console.log(`[ambient] [#${ch}] ${line}`);
      } else {
        console.log(`[ambient] [#${ch}] PASS`);
      }
    } catch (e) { console.error('[ambient]', e.message); }
    finally { ambientBusy = false; }
    break; // at most one channel per tick
  }
}
if (ambientEnabled) {
  setInterval(ambientTick, AMBIENT_CHECK_MS);
  console.log(`[ambient] ON — channels=${ambientChannels.join(',')} gap=${AMBIENT_GAP_MS / 1000}s chance=${AMBIENT_CHANCE}`);
}

// ---- Deferred, BATCHED, context-aware moderation (ENABLE_DEFERRED_MOD) -----------
// AI moderation is the primary path here, but it must NOT hog the GPU (the 8B shares the
// 2060 with whatever Nick is gaming). Per Nick: "once every 10s, maybe even 60s — messages
// don't need to be deleted fast asf." So instead of one inference per message, eligible
// messages are queued, held MOD_DELAY for after-context, and then a worker wakes every
// MOD_TICK_SEC and judges a whole BATCH of them in a SINGLE inference (ai.judgeBatch) — one
// short GPU burst per tick, not a steady stream. The deterministic hard-floor in
// moderation.check() still acts INSTANTLY on unambiguous slurs/harassment, independent of
// this — so even if the GPU is busy or ollama is down, the channel is never unprotected.
const MOD_DELAY_MS = Number(process.env.MOD_DELAY_SEC || 20) * 1000;   // after-context hold before a line is eligible
const MOD_TICK_MS = Math.max(5, Number(process.env.MOD_TICK_SEC || 15)) * 1000; // how often the batch worker fires
const MOD_BATCH_MAX = Math.max(1, Number(process.env.MOD_BATCH_MAX || 12));     // max lines judged in one inference
const MOD_QUEUE_MAX = Math.max(20, Number(process.env.MOD_QUEUE_MAX || 300));   // backlog cap (drop-oldest beyond)
const modQueue = [];
let modWorking = false;

// Mirror maybeAIJudge's guards: skip immune/trusted/lenient/regulars and too-short lines.
function deferredEligible(tags, level, channel, clean, f) {
  const login = (tags.username || '').toLowerCase();
  if (level >= f.immunityLevel || moderation.isTrusted(login) || moderation.isLenient(login) || regulars.isRegular(norm(channel), login)) return false;
  if (clean.length < f.aiModeration.minLength) return false;
  return true;
}

function enqueueJudge(item) {
  item.at = Date.now();
  modQueue.push(item);
  // Bound the backlog: a chat flood must not grow memory or stack inferences forever. Drop the
  // OLDEST overflow — it was already screened by the instant hard-floor; only its AI re-judge
  // is skipped. Logged so silent truncation is visible.
  if (modQueue.length > MOD_QUEUE_MAX) {
    const dropped = modQueue.splice(0, modQueue.length - MOD_QUEUE_MAX);
    console.log(`[defmod] queue over ${MOD_QUEUE_MAX}, dropped ${dropped.length} oldest unjudged (hard-floor already ran)`);
  }
}

// Cheap LOCAL standing (no Helix call) for a sender — lets the batch judge weigh banter-from-a-
// regular vs targeting-from-a-stranger without N network lookups per tick. The follow-age/
// account-age nuance stays in the instant trustGate path.
function standingOf(ch, login) {
  if (regulars.isRegular(ch, login)) return 'established regular';
  let n = 0;
  try { if (process.env.ENABLE_PERSONAS === '1') { const ps = require('./lib/personas').get(ch, login); n = (ps && ps.msg_count) || 0; } } catch { /* best-effort */ }
  return n >= 10 ? `~${n} msgs seen` : 'little/no history';
}

// Fire once per MOD_TICK: judge ONE channel's aged backlog as a single batch (one inference).
// Picking a single channel per tick keeps it to one GPU burst even when several channels are
// busy; the others ride the next tick (latency is fine — "not fast asf").
async function processModBatch() {
  if (modWorking) return;
  const now = Date.now();
  const aged = modQueue.filter((it) => now - it.at >= MOD_DELAY_MS);
  if (!aged.length) return;
  // Channel of the OLDEST aged item, then up to MOD_BATCH_MAX of THAT channel's aged items.
  const ch = norm(aged[0].channel);
  const jobs = aged.filter((it) => norm(it.channel) === ch).slice(0, MOD_BATCH_MAX);
  // Remove the chosen jobs from the live queue.
  const chosen = new Set(jobs);
  for (let i = modQueue.length - 1; i >= 0; i--) if (chosen.has(modQueue[i])) modQueue.splice(i, 1);
  modWorking = true;
  try {
    const items = jobs.map((job, idx) => {
      const login = (job.tags.username || '').toLowerCase();
      const clean = moderation.cleanText(job.message, job.tags);
      return { n: idx + 1, user: `${login} (${standingOf(ch, login)})`, text: clean, job, login, clean };
    });
    const ctx = {
      // PLAIN transcript (no ">>" marker — in batch mode the lines under review are listed
      // separately, so a stray ">>" would mislead the judge into singling out a context line).
      context: recentLines('#' + ch, 24).join('\n'),
      streamer: streamerDesc('#' + ch),
      scene: scene.get('#' + ch),
    };
    const verdicts = await ai.judgeBatch(items.map((it) => ({ n: it.n, user: it.user, text: it.text })), ctx);
    for (const it of items) {
      const v = verdicts.get(it.n) || { toxic: false, bait: false, reason: '' };
      const job = it.job;
      // Toxicity acts only when it SHOULD: the harassment/contextual path (borderline) always
      // protects; the general backstop acts ONLY where aiModeration is enabled (home). On a
      // snark-only channel (Ana/Kaze) a non-borderline toxic verdict is intentionally ignored.
      if (v.toxic && (job.borderline || moderation.filtersFor(ch).aiModeration.enabled)) {
        chatlog.log({ type: 'ai-mod', channel: ch, user: it.login, text: it.clean, reason: (job.borderline ? 'contextual: ' : 'AI: ') + (v.reason || ''), action: 'deferred-batch', scene: ctx.scene });
        if (job.borderline) {
          applyDecision(moderation.harassmentDecision(it.login, job.level, ch, 'AI (context): ' + (v.reason || 'harassment'), 'soft'), job.tags, job.channel, job.message);
        } else {
          const f = moderation.filtersFor(ch);
          applyDecision({ action: f.aiModeration.action, duration: f.aiModeration.duration, reason: 'AI: ' + v.reason, tier: 'soft' }, job.tags, job.channel, job.message);
        }
      } else if (!job.borderline && !v.toxic && v.bait && snarkOn(job.channel) && snarkWorthy(it.clean)
          && snarkStranger(job.channel, it.login, job.level) // standing lock: ONLY a true stranger
          && !translate.looksForeign(it.clean)
          && !aiOnCooldown('snark:' + ch + ':' + it.login) && !aiChannelOnCooldown(ch) && !inRaidGrace(ch)) {
        // bait is only a MAYBE — second-pass wholesomeness check must confirm genuine hostility.
        ai.verifySnark(it.clean, { context: ctx.context })
          .then((confirmed) => {
            if (!confirmed) { console.log(`[snark] skipped (not clearly troll): ${it.login} "${it.clean.slice(0, 50)}"`); return; }
            return ai.snark(it.clean, { context: ctx.context }).then((s) => {
              const r = ai.tidy(s, cfg.maxReplyChars);
              if (!r) return;
              sendTo(job.channel, `@${job.tags.username} ${r}`);
              chatlog.log({ type: 'snark', channel: ch, user: it.login, text: it.clean, reply: r });
              console.log(`[snark] [#${ch}] ${it.login}: "${it.clean.slice(0, 60)}" -> ${r}`);
            });
          })
          .catch(() => {});
      }
    }
    const flagged = items.filter((it) => (verdicts.get(it.n) || {}).toxic).length;
    console.log(`[defmod] [#${ch}] batch judged ${items.length} (${flagged} flagged)${ctx.scene ? ' [scene: ' + ctx.scene.slice(0, 40) + ']' : ''}; ${modQueue.length} still queued`);
  } catch (e) { console.error('[defmod]', e.message); }
  finally { modWorking = false; }
}

if (process.env.ENABLE_DEFERRED_MOD === '1') {
  const iv = setInterval(processModBatch, MOD_TICK_MS);
  if (iv.unref) iv.unref();
  console.log(`[defmod] batched AI moderation ON (hold ${MOD_DELAY_MS / 1000}s, tick ${MOD_TICK_MS / 1000}s, batch ≤${MOD_BATCH_MAX})`);
}

// Relationship trust-gate: a LOW-TRUST sender (NOT a regular AND [account < TRUST_ACCT_DAYS old
// OR not following OR little history]) aiming VIOLENCE/AGGRESSION at a KNOWN member or the
// streamer is unwelcome targeting → remove it. The SAME words from an established regular are
// banter and never reach here (regulars are excluded). Async (Helix) but returns early — the
// follower/account lookup only runs for the rare aggression+known-target+non-regular combo.
const TRUST_ACCT_DAYS = Number(process.env.TRUST_ACCT_DAYS || 14);
const TRUST_MIN_MSGS = Number(process.env.TRUST_MIN_MSGS || 10);
async function trustGate(channel, tags, message, level) {
  const ch = norm(channel);
  const login = (tags.username || '').toLowerCase();
  const F = moderation.filtersFor(ch);
  if (!F.harassment || !F.harassment.enabled) return false;
  if (level >= F.immunityLevel || moderation.isTrusted(login) || moderation.isLenient(login)) return false;
  if (regulars.isRegular(ch, login)) return false; // established regulars keep banter freedom
  const clean = moderation.cleanText(message, tags);
  if (!moderation.hasAggression(clean, F.harassment)) return false; // no violence marker → not this rule
  const tgts = targets.resolveTargets(channel, message, ch, (process.env.TWITCH_USERNAME || '').toLowerCase());
  if (!tgts.length) return false; // not aimed at a known member/streamer
  // Low-trust? brand-new account OR not following OR little message history. Unverifiable => low-trust.
  let lowTrust = true;
  try {
    const sig = await social.signals(channel, login, tags['user-id']);
    const ps = (() => { try { return process.env.ENABLE_PERSONAS === '1' ? require('./lib/personas').get(ch, login) : null; } catch { return null; } })();
    const newAcct = sig.accountDays != null && sig.accountDays < TRUST_ACCT_DAYS;
    const notFollowing = sig.follows === false;
    const fewMsgs = !ps || (ps.msg_count || 0) < TRUST_MIN_MSGS;
    lowTrust = newAcct || notFollowing || fewMsgs;
  } catch (e) { lowTrust = true; }
  if (!lowTrust) return false;
  const who = tgts.map((t) => t.name).join(', ');
  chatlog.log({ type: 'trust-gate', channel: ch, user: login, text: clean, target: who, action: 'remove' });
  console.log(`[trustgate] [#${ch}] low-trust ${login} aimed aggression at ${who}: "${clean.slice(0, 70)}"`);
  // SOFT tier: on standground channels (Nick/Kaze) this becomes a clapback instead of a removal.
  applyDecision({ ...moderation.escalate(login, 'delete', 0), reason: 'low-trust targeting of a member', tier: 'soft' }, tags, channel, message);
  return true;
}

// Mode-aware dispatch (Nick 2026-06-04: "I don't want ANY messages deleted, just snarky —
// only Ana gets the better mod with deleted messages").
//   STANDGROUND channels (#nickbhai + #kazehub): NOTHING is ever removed. A genuine bad-behavior
//   hit (hard tier = slur/harassment/banned/username; soft tier = AI-toxic/bait/trust-gate/
//   injection) becomes a snarky CLAPBACK instead. Pure nuisance/formatting hits (caps, symbols,
//   emotes, repetition, length, links — no `tier`) are just LEFT ALONE (no delete, no snark —
//   snarking someone for "yoooo" or a link is dumb).
//   STRICT channels (#chillwithana = Ana): full enforcement (delete/timeout/ban) as before.
// ⚠️ Tradeoff Nick accepted: a genuine slur on #nickbhai/#kazehub is now snarked, not removed —
//   so it stays visible (small Twitch-ToS exposure on his own channel). Toggle back per-decision
//   by enforcing hard-tier if he ever wants it.
function applyDecision(decision, tags, channel, message) {
  if (!decision) return;
  const mode = moderation.modeFor(norm(channel));
  if (mode === 'standground') {
    if (decision.tier === 'hard' || decision.tier === 'soft') clapback(tags, channel, message, decision.reason);
    return; // never remove anything on standground channels (Kaze)
  }
  if (mode === 'protect') {
    // #nickbhai (Nick 2026-06-09): no snark; SOFT hits silent; HARD hits act only vs a NEW account.
    if (decision.tier === 'hard') protectEnforce(decision, tags, channel, message);
    return; // soft tier = log-only (kills the false-positive clapbacks on Hinglish banter)
  }
  enforce(decision, tags, channel, message); // strict channels (Ana) only
}

// PROTECT-mode enforcement (#nickbhai): a HARD-tier hit (slur / sexual harassment / group hate)
// is actioned ONLY when the sender is a brand-NEW account (< PROTECT_MAX_ACCT_DAYS) that isn't a
// regular/trusted/lenient — i.e. a throwaway like noturtype7. Action is delete + timeout, NEVER an
// auto-ban (Nick bans manually). Established users and old-account friends (who say edgy banter)
// are SPARED and just logged for his review. Unknown account age => treat as NOT new => spare.
const PROTECT_MAX_ACCT_DAYS = Number(process.env.PROTECT_MAX_ACCT_DAYS || 30);
const PROTECT_TIMEOUT_SEC = Number(process.env.PROTECT_TIMEOUT_SEC || 600);
async function protectEnforce(decision, tags, channel, message) {
  const ch = norm(channel);
  const login = (tags.username || '').toLowerCase();
  const clean = moderation.cleanText(message, tags);
  if (regulars.isRegular(ch, login) || moderation.isTrusted(login) || moderation.isLenient(login)) {
    chatlog.log({ type: 'mod-spared', channel: ch, user: login, text: clean, reason: decision.reason, note: 'established user — left for manual review' });
    console.log(`[protect] [#${ch}] SPARED ${login} (established): ${decision.reason} — "${clean.slice(0, 60)}"`);
    return;
  }
  let accountDays = null;
  try { const sig = await social.signals(channel, login, tags['user-id']); accountDays = sig.accountDays; } catch { accountDays = null; }
  const isNew = accountDays != null && accountDays < PROTECT_MAX_ACCT_DAYS;
  if (!isNew) {
    chatlog.log({ type: 'mod-spared', channel: ch, user: login, text: clean, reason: decision.reason, accountDays, note: 'not a new account — left for manual review' });
    console.log(`[protect] [#${ch}] SPARED ${login} (acct ${accountDays == null ? 'age unknown' : accountDays + 'd'}): ${decision.reason} — "${clean.slice(0, 60)}"`);
    return;
  }
  // New account + hard-tier abuse: delete the message, then timeout. Never ban.
  await enforce({ action: 'delete', reason: decision.reason, tier: 'hard' }, tags, channel, message);
  await enforce({ action: 'timeout', duration: decision.duration || PROTECT_TIMEOUT_SEC, reason: decision.reason, tier: 'hard' }, tags, channel, message);
  chatlog.log({ type: 'mod-protect', channel: ch, user: login, text: clean, reason: decision.reason, action: 'delete+timeout', accountDays });
  console.log(`[protect] [#${ch}] ACTIONED ${login} (new acct ${accountDays}d) delete+timeout: ${decision.reason} — "${clean.slice(0, 60)}"`);
}

// Roast an offender instead of actioning them (standground mode). Light per-user + per-channel
// cooldown so the bot itself doesn't flood; otherwise it keeps roasting (no escalation, per Nick).
async function clapback(tags, channel, message, reason) {
  const ch = norm(channel);
  const login = (tags.username || '').toLowerCase();
  if (aiOnCooldown('clap:' + ch + ':' + login)) return;
  try {
    const clean = moderation.cleanText(message, tags);
    const s = ai.tidy(await ai.snark(clean, { context: recentContext(channel), scene: scene.get(channel) }), cfg.maxReplyChars);
    if (!s) return;
    sendTo(channel, `@${tags.username} ${s}`);
    chatlog.log({ type: 'clapback', channel: ch, user: login, text: clean, reply: s, reason });
    console.log(`[clapback] [#${ch}] ${login}: "${clean.slice(0, 50)}" -> ${s}`);
  } catch (e) { console.error('[clapback]', e.message); }
}
// Short host descriptor — gender lets the judge read "cunt" aimed at the male streamer as banter.
function streamerDesc(channel) {
  const c = norm(channel);
  if (isHome(channel)) return 'NickBhai (he/him), a man';
  const meta = guests.get(c) || {};
  return c + (meta.pronouns ? ' (' + meta.pronouns + ')' : '');
}

// A context-dependent slur (cunt/bitch/whore/...) was used. Per Nick: don't time out blindly
// — let the AI rule on it WITH recent-chat context, even a few seconds late. Serialized via
// judgeBusy with a short retry so it is NEVER dropped, but never runs two 8B calls at once.
function reviewContextualSlur(message, tags, level, channel, tries = 0) {
  if (judgeBusy) {
    if (tries < 6) setTimeout(() => reviewContextualSlur(message, tags, level, channel, tries + 1), 1500);
    return;
  }
  const login = (tags.username || '').toLowerCase();
  const clean = moderation.cleanText(message, tags);
  judgeBusy = true;
  ai.judge(clean, { suspect: moderation.isSuspect(login), context: recentContext(channel), streamer: streamerDesc(channel), borderline: true })
    .then((v) => {
      chatlog.log({ type: 'ai-mod', channel: norm(channel), user: login, text: clean, reason: 'contextual: ' + (v.reason || ''), action: v.toxic ? 'timeout/ban' : 'cleared' });
      if (v.toxic) {
        applyDecision(moderation.harassmentDecision(login, level, norm(channel), 'AI (context): ' + (v.reason || 'harassment'), 'soft'), tags, channel, message);
      } else {
        console.log(`[mod] [#${norm(channel)}] context-dependent word CLEARED by AI for ${login}: "${clean.slice(0, 80)}"`);
      }
    })
    .catch(() => {})
    .finally(() => { judgeBusy = false; });
}

// Auto-translate a foreign-language (non-Latin-script) line to English, posted as a plain chat
// message (NOT spoken — only @mention replies/alerts use TTS). Emote/7TV-stripped first so an
// emote-heavy line isn't mistaken for foreign text. Throttled per channel + one-in-flight so a
// burst of foreign messages can't spam chat or stack Ollama calls.
let translateBusy = false;
const lastAutoTranslate = new Map(); // norm(channel) -> ts
function maybeAutoTranslate(channel, tags, message) {
  if (translateBusy) return;
  const clean = moderation.cleanText(message, tags);
  if (!translate.looksForeign(clean)) return;
  const k = norm(channel);
  if (Date.now() - (lastAutoTranslate.get(k) || 0) < 5000) return; // light per-channel throttle
  lastAutoTranslate.set(k, Date.now());
  translateBusy = true;
  translate.translate(clean)
    .then((out) => {
      const t = translate.clean(out, 280);
      // Drop empty results and ones the model left in the original script (failed translation).
      if (t && !translate.looksForeign(t)) sendTo(channel, `🌐 ${tags['display-name'] || tags.username}: ${t}`);
    })
    .catch((e) => console.error('[translate]', e.message))
    .finally(() => { translateBusy = false; });
}

// "Boomerang mod" (Kaze's request, per-channel `boomerangMod`): if a viewer asks the bot to
// ban/timeout SOMEONE ELSE, don't comply — playfully time the REQUESTER out 10s with snark.
const MOD_VERB_RE = /\b(ban|timeout|time ?out|mute|silence|unban|vanish)\b/i;
const PRONOUN_TARGET_RE = /\b(him|her|them|they|this guy|that guy|this dude|that dude|this person|that person|that mf|this mf)\b/i;
const DURATION_RE = /\b\d+\s*(s|sec|secs|second|seconds|m|min|mins|minute|minutes|h|hr|hrs|hour|hours|day|days|week|weeks|month|months|year|years|yr|yrs)\b/i;
// verb directly followed by a name-like token that ISN'T a generic word ("ban dragonmonk",
// "timeout sidprimee") — excludes capability questions like "ban people" / "timeout me".
const VERB_NAME_TARGET_RE = /\b(?:ban|time ?out|mute|silence)\s+@?(?!me\b|us\b|people\b|everyone\b|anyone\b|someone\b|somebody\b|him\b|her\b|them\b|this\b|that\b|for\b|the\b|a\b)[a-z0-9_]{2,}/i;
function isModActionRequest(q) {
  if (!MOD_VERB_RE.test(q)) return false; // \b: "banned"/"timeouts" as words still hit; "ban" inside another word won't
  // It's a request to action someone if there's any target signal: @name, a bare name after
  // the verb, a pronoun, or a duration ("for 58 years", "5 mins").
  return /@\w+/.test(q) || VERB_NAME_TARGET_RE.test(q) || PRONOUN_TARGET_RE.test(q) || DURATION_RE.test(q);
}
const BOOMERANG_LINES = [
  'nice try — snitches get the timeout. enjoy 10 seconds, on me.',
  'I don\'t do hits for hire. YOU get 10 seconds for asking though.',
  'imagine using me as your personal hitman. *bonk* — 10s, think about what you did.',
  'wrong hotline. this is the "you get timed out for tattling" line. see you in 10.',
  'the only one getting bonked here is you, rat. 10 seconds.',
  'lol no. but I AM timing out tattletales today — byeee for 10.',
  'cute that you thought I\'d listen. 10 seconds in the bin for you instead.',
  'I answer to Kaze, not you — and Kaze finds snitching hilarious. 10s.',
];
const pickBoomerang = () => BOOMERANG_LINES[Math.floor(Math.random() * BOOMERANG_LINES.length)];

// ---------- Lifecycle ----------
client.on('connected', async (addr, port) => {
  console.log(`[bot] connected ${addr}:${port} as "${cfg.username}" | home: #${cfg.channel}${guestChannels.length ? ' | guests: ' + guestChannels.map((c) => '#' + c + (moderation.isModeratedChannel(c) ? '(moderated)' : '')).join(', ') : ''}`);
  await twitch.loadScopes();
  canBan = twitch.hasScope('moderator:manage:banned_users');
  canDelete = twitch.hasScope('moderator:manage:chat_messages');
  console.log(`[bot] scopes: ${twitch.scopes.join(', ') || '(none)'}`);
  console.log(`[bot] moderation actions -> timeout/ban: ${canBan ? 'ON' : 'OFF (need scope)'}, delete: ${canDelete ? 'ON' : 'OFF (need scope)'}`);
  console.log(`[bot] AI triggers: @${triggers.join(', @')} | brain: claude-cli (${process.env.CLAUDE_MODEL || 'haiku'})`);
  timers.start(say, cfg.channel);
  // Live title/category is refreshed on-demand when the bot is @mentioned (see ai path),
  // so the AI knows what's actually happening (co-working / gaming / IRL). No idle polling.
  livecontext.start();
  // Honor the dashboard's manual "alerts paused" switch (mutes spoken + on-screen alerts).
  alertpause.start();
  // Follows come via EventSub (not IRC). Subs/cheers/raids are handled by tmi.js below.
  // Follows are VOICE-ONLY (no chat post) — they used to spam chat with hundreds of
  // "thanks for the follow" lines during a follow-bot flood. There is NO auto-cap (a legit
  // 500-follow collab burst must all be spoken); flood control is MANUAL via alerts-pause.
  if (twitch.hasScope('moderator:read:followers')) {
    eventsub.start((f) => { if (greetings.shouldVoiceFollow(f.login)) announce('follow', { user: f.name }); });
    console.log(`[bot] follow alerts: ${cfg.enableVoiceAlerts ? 'VOICE (EventSub)' : 'OFF (ENABLE_VOICE_ALERTS=false)'}`);
  } else {
    console.log('[bot] follow alerts: OFF (token missing moderator:read:followers)');
  }
  if (cfg.enableOverlay) {
    nowplaying.start();
    if (cfg.enableVoice) console.log(`[bot] voice: ${(await tts.health()) ? 'TTS server UP' : 'TTS server DOWN'}`);
  }
  console.log('[bot] ready.');
});

client.on('message', async (channel, tags, message, self) => {
  if (self) return;
  const home = isHome(channel);
  const login = (tags.username || '').toLowerCase();
  // Never moderate or learn from platform/channel bots (StreamElements posting the channel's
  // own Discord link was getting deleted; they also polluted persona memory). They aren't people.
  const moderated = (home || moderation.isModeratedChannel(norm(channel))) && !KNOWN_BOTS.has(login);
  // levelOf uses the CURRENT channel so the channel's own broadcaster/mods are immune.
  const level = moderated ? perms.levelOf(tags, norm(channel)) : 0;
  // ---- Channel-point redeem capture (DATA-GATHERING ONLY, 2026-06-04) ----------------
  // A message sent THROUGH a channel-points reward carries the `custom-reward-id` IRCv3 tag
  // (no API/auth needed — works on Kaze's channel too). Goal: understand redeems (e.g. Kaze's
  // "timeout someone" reward) so the judge never misreads them. For now we ONLY observe: log
  // the reward id + text so the next real stream gives us actual samples (the reward TITLE is
  // broadcaster-private, so we fingerprint by id + hand-label later). No behavior change yet.
  const rewardId = tags['custom-reward-id'] || null;
  if (rewardId) {
    console.log(`[redeem] [#${norm(channel)}] ${login} reward=${rewardId} text="${String(message).slice(0, 80)}"`);
    chatlog.log({ type: 'redeem', channel: norm(channel), user: login, rewardId, text: message });
  }

  // ---- Moderation: home + configured friends' channels (chillwithana, kazehub) ----
  if (moderated) {
    // Keep this line in the channel's recent-chat buffer for AI context (before any action).
    const msgId = noteRecent(channel, login, message);
    // Deferred mode: keep the auto-inferred "what's on stream" scene fresh (throttled internally).
    if (process.env.ENABLE_DEFERRED_MOD === '1') scene.maybeUpdate(norm(channel), recentLines(channel)).catch(() => {});
    // Rules first (instant); channel selects the per-channel profile + correct broadcaster_id.
    const decision = moderation.check(message, tags, level, norm(channel));
    // Capture every line on a moderated channel (home + friends') for later review.
    chatlog.log({ type: 'msg', channel: norm(channel), user: login, level, text: message, ...(rewardId ? { rewardId } : {}), ...(decision ? { modAction: decision.action, modReason: decision.reason } : {}) });
    if (decision) { applyDecision(decision, tags, channel, message); return; }
    // Relationship trust-gate: low-trust stranger aiming aggression at a known member/streamer
    // → remove now, before it counts toward standing or waits on the AI. (Returns instantly for
    // normal lines; only does a Helix lookup for the rare aggression+known-target+non-regular case.)
    if (process.env.ENABLE_DEFERRED_MOD === '1' && await trustGate(channel, tags, message, level)) return;
    // Clean message → count toward this user's "regular" standing on this channel.
    regulars.note(norm(channel), login);
    // Persona memory (flag-gated): buffer the line so the background condenser can learn
    // who this viewer is over time. Lazy-require so ENABLE_PERSONAS=off never loads sqlite.
    if (process.env.ENABLE_PERSONAS === '1') {
      try { require('./lib/personas').note(norm(channel), login, tags['display-name'] || tags.username, message); } catch (e) { /* never break chat over memory */ }
    }
    // Context-dependent slur (cunt/bitch/...) → let the AI rule WITH chat context. Otherwise
    // the normal background AI backstop. Both skip mods/broadcaster + trusted users.
    const F = moderation.filtersFor(norm(channel));
    const isContextual = F.harassment.enabled && level < F.immunityLevel && !moderation.isTrusted(login) && !moderation.isLenient(login)
        && moderation.hasContextualSlur(moderation.cleanText(message, tags), F.harassment);
    if (process.env.ENABLE_DEFERRED_MOD === '1') {
      // Deferred, context-aware path: hold for MOD_DELAY, then judge with scene + before/after window.
      const clean = moderation.cleanText(message, tags);
      if (isContextual) enqueueJudge({ channel, tags, message, level, msgId, borderline: true });
      else if (deferredEligible(tags, level, channel, clean, F)
          // Judge a non-borderline line if the toxicity backstop is on (home), OR — on a snark-only
          // channel (Ana/Kaze) — only when the sender is a true stranger eligible for a clapback,
          // so we never burn an inference judging a known chatter we'd never snark anyway.
          && (F.aiModeration.enabled || (snarkEnabled && snarkStranger(channel, login, level)))) {
        enqueueJudge({ channel, tags, message, level, msgId, borderline: false });
      }
    } else if (isContextual) {
      reviewContextualSlur(message, tags, level, channel);
    } else {
      maybeAIJudge(message, tags, level, channel);
    }
  }

  // ---- Home channel only: commands, chat capture, timers ----
  if (home) {
    timers.onMessage();

    // IRL guardian command bridge: "!g <text>" from the broadcaster/operators -> inbox file
    // for the looping guardian Claude. Intercepted BEFORE the normal "!" command handler.
    if (GUARDIAN_CMD_RE.test(message)) {
      if (isGuardianOperator(login)) {
        const text = message.replace(GUARDIAN_CMD_RE, '').trim();
        appendGuardianInbox(login, text);
        say(`@${tags['display-name'] || login} 📥 queued for guardian${text ? `: "${text.slice(0, 80)}"` : ' (status check)'}`);
        console.log(`[guardian] queued from ${login}: ${text || '(status check)'}`);
      }
      return;
    }

    // Commands
    if (message.startsWith('!')) {
      const parts = message.slice(1).trim().split(/\s+/);
      const name = (parts.shift() || '').toLowerCase();
      if (!name) return;
      try {
        const out = await commands.handle({
          name, args: parts, raw: message, tags, level,
          channelLogin: cfg.channel, store: require('./lib/store'), say,
        });
        if (out) say(out);
      } catch (e) { console.error('[cmd]', name, e.message); }
      return;
    }
  }

  // ---- AI @mention chat — runs in ALL channels; guest channels get a neutral persona ----
  const q = extractMention(message);
  if (q === null) {
    // Not addressed to the bot. On moderated channels, auto-translate clearly-foreign
    // (non-Latin-script) lines so chat can follow along. Skips commands and Hinglish.
    if (moderated && autoTranslateEnabled && !message.startsWith('!')) maybeAutoTranslate(channel, tags, message);
    return;
  }
  if (!q) { sendTo(channel, `@${tags.username} you rang? Ask me something!`); return; }
  // Strip emotes from the question before the brain sees it, so an emote like "ogsoul2HUH"
  // isn't read as a person ("OG soul"). cleanText is indexed on the ORIGINAL message (Twitch
  // emote offsets), so clean first, THEN re-strip the @trigger.
  let qClean = moderation.cleanText(message, tags);
  for (const t of triggers) qClean = qClean.replace(new RegExp('@' + t.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'gi'), '');
  qClean = qClean.replace(/\s+/g, ' ').trim();
  // Emote-only / contentless mention → greet the ACTUAL sender by name, instead of handing the
  // model an empty prompt that makes it grab a name from the lore list ("What's up Monk?").
  if (qClean.replace(/[^a-z0-9]/gi, '').length < 2) {
    sendTo(channel, `@${tags.username} ${pickGreeting(tags['display-name'] || tags.username)}`);
    return;
  }
  const question = qClean.slice(0, cfg.maxQuestionChars);
  const askerLevel = perms.levelOf(tags, norm(channel));

  // MODERATION (not chat): boomerang a ban/timeout request back onto the asker. Handled
  // IMMEDIATELY and is NEVER gated by the chat cooldown below — modding always responds.
  if (moderated && moderation.filtersFor(norm(channel)).boomerangMod
      && askerLevel < perms.LEVELS.moderator && !moderation.isTrusted(login)
      && isModActionRequest(question)) {
    try {
      const bid = await twitch.channelId(channel);
      if (canBan) { try { await twitch.timeout(tags['user-id'], 10, 'asked the bot to mod someone', bid); } catch (e) { console.error('[mod]', e.message); } }
    } catch (e) { console.error('[mod]', e.message); }
    sendTo(channel, `@${tags.username} ${pickBoomerang()}`);
    console.log(`[mod] [#${norm(channel)}] boomerang timeout ${login} 10s (asked bot to mod someone): "${question.slice(0, 60)}"`);
    return;
  }

  // OWNER TEACHES THE BOT A FACT (Nick: "auto-capture from my chat"). When NickBhai (the owner)
  // @mentions and states a durable fact about a person, extract + persist it so the bot REMEMBERS
  // (home -> lore.json regulars, guest -> guests.json people; both hot-reload). Runs before the
  // cooldown so teaching is never gated. Owner-only. Two paths: an EXPLICIT "make note/remember…"
  // trigger that ALWAYS captures (incl. Nick's own stance toward a person), and the passive
  // looksLikeFact heuristic for offhand "X is Y" statements. On a save it confirms and skips reply.
  if (login === cfg.channel) {
    const explicitPayload = teach.explicitTrigger(question);
    if (explicitPayload || teach.looksLikeFact(question)) {
      const fact = await teach.extractFact(explicitPayload || question, { explicit: !!explicitPayload });
      if (fact) {
        const saved = teach.remember(home, norm(channel), fact.person, fact.note);
        if (saved) {
          sendTo(channel, `@${tags['display-name'] || tags.username} got it — noting that down: ${saved.name} (${saved.note})`);
          chatlog.log({ type: 'teach', channel: norm(channel), user: login, person: saved.name, note: saved.note });
          console.log(`[teach] [#${norm(channel)}] saved ${saved.name} := "${saved.note}" (${saved.where})`);
          return;
        }
      }
      // Explicit command but nothing usable extracted → tell Nick instead of silently chatting.
      if (explicitPayload) {
        sendTo(channel, `@${tags['display-name'] || tags.username} couldn't tell who that's about — try "make note <name> <fact>".`);
        console.log(`[teach] [#${norm(channel)}] explicit trigger, no person extracted from: "${explicitPayload}"`);
        return;
      }
    }
  }

  // Conversational AI back-and-forth — per-user cooldown PLUS an optional channel-wide
  // cooldown (Kaze = 15s). Both gate ONLY chat replies, never the boomerang above.
  if (aiOnCooldown(norm(channel) + ':' + login)) return;
  if (aiChannelOnCooldown(norm(channel))) return;
  console.log(`[ai] #${norm(channel)} ${login}: ${q.slice(0, 80)}`);
  try {
    // Refresh THIS channel's live title/category on-demand (max once / 5 min) so the reply
    // knows what's actually happening. No mention = no poll.
    await livecontext.ensureFresh(norm(channel));
    // Who's asking? Pass identity + role so "who am I?" stops being a blind guess and the
    // bot recognises the owner (Nick) / regulars. levelOf is per-channel (broadcaster of the
    // CURRENT channel = level 4), so it works on guest channels too.
    const speaker = {
      name: tags['display-name'] || tags.username,
      login,
      level: askerLevel,
      role: perms.nameOf(askerLevel),
      regular: regulars.isRegular(norm(channel), login),
    };
    const opts = home
      ? { speaker }
      : { guest: true, channel: norm(channel), meta: guests.get(norm(channel)), speaker };
    const reply = ai.tidy(await ai.chat(question, opts), cfg.maxReplyChars) || 'hmm, my brain blanked. try again?';
    sendTo(channel, `@${tags.username} ${reply}`);
    // Log the question->reply pair on EVERY channel (incl. guests) for later review/tuning —
    // the `channel` field tells them apart. Overlay + TTS stay home-only.
    chatlog.log({ type: 'ai', channel: norm(channel), user: login, question, reply });
    if (home && cfg.enableOverlay) {
      let audio = null;
      if (cfg.enableVoice) {
        const v = await tts.speak(reply);
        if (v) audio = '/tts/' + v.file;
      }
      overlay.broadcast({ type: 'ai', user: tags['display-name'] || tags.username, question, answer: reply, audio });
    }
  } catch (e) {
    console.error('[ai]', e.message);
    sendTo(channel, `@${tags.username} my brain is offline right now 🤖`);
    chatlog.log({ type: 'ai', channel: norm(channel), user: login, question: q, error: e.message });
  }
});

// ---------- Thank-yous for subs / cheers / raids (follows handled via EventSub) ----------
// greet()    → chat line.  announce() → Virtual Nick speaks it + shows an alert bubble.
function greet(kind, vars) { const m = greetings.render(kind, vars); if (m) say(m); }
async function announce(kind, vars) {
  if (!cfg.enableVoiceAlerts || !cfg.enableOverlay) return;
  // Manual kill-switch: when Nick hits "alerts paused" on the dashboard, suppress the
  // spoken + on-screen alert (the dashboard alerts tab still logs the event).
  if (alertpause.isPaused()) { console.log(`[alert] ${kind} suppressed (alerts paused)`); return; }
  const text = greetings.renderVoice(kind, vars);
  if (!text) return;
  let audio = null;
  if (cfg.enableVoice) {
    try { const v = await tts.speak(text); if (v) audio = '/tts/' + v.file; }
    catch (e) { console.error('[alert] tts', e.message); }
  }
  overlay.broadcast({ type: 'alert', kind, label: greetings.voiceLabel(kind), text, audio });
  console.log(`[alert] ${kind}: ${text}`);
}

// Auto-shoutout a raider (same as a mod typing !so @them): fire the native Twitch
// shoutout if scoped, then post the love message. Toggle: ENABLE_AUTO_SHOUTOUT=false.
const autoSoEnabled = process.env.ENABLE_AUTO_SHOUTOUT !== 'false';
async function autoShoutout(login) {
  try {
    const u = await twitch.getUserByLogin(login);
    if (!u) return;
    if (twitch.hasScope('moderator:manage:shoutouts')) {
      try { await twitch.shoutout(u.id); } catch (e) { console.error('[so]', e.message); }
    }
    say(`Go show ${u.display_name} some love over at twitch.tv/${u.login} 💜`);
    console.log(`[so] auto-shoutout ${u.login} (raid)`);
  } catch (e) { console.error('[so]', e.message); }
}

client.on('subscription', (channel, username, methods, message, userstate) => {
  if (!isHome(channel)) return;
  const u = userstate['display-name'] || username;
  greet('sub', { user: u });
  announce('sub', { user: u });
});
client.on('resub', (channel, username, months, message, userstate) => {
  if (!isHome(channel)) return;
  const u = userstate['display-name'] || username;
  const m = Number(userstate['msg-param-cumulative-months']) || months || 1;
  greet('resub', { user: u, months: m });
  announce('resub', { user: u, months: m });
});
client.on('subgift', (channel, username, streakMonths, recipient, methods, userstate) => {
  if (!isHome(channel)) return;
  const u = userstate['display-name'] || username;
  greet('subgift', { user: u, recipient });
  announce('subgift', { user: u, recipient });
});
client.on('submysterygift', (channel, username, numbOfSubs, methods, userstate) => {
  if (!isHome(channel)) return;
  const u = userstate['display-name'] || username;
  greet('submystery', { user: u, count: numbOfSubs });
  announce('submystery', { user: u, count: numbOfSubs });
});
client.on('cheer', (channel, userstate, message) => {
  if (!isHome(channel)) return;
  const u = userstate['display-name'] || userstate.username;
  greet('cheer', { user: u, bits: userstate.bits });
  announce('cheer', { user: u, bits: userstate.bits });
});
client.on('raided', (channel, username, viewers) => {
  recentRaid.set(norm(channel), Date.now()); // suppress snark during the raid-hype flood (all channels, incl. guests)
  if (!isHome(channel)) return;
  greet('raid', { user: username, viewers });
  announce('raid', { user: username, viewers });
  if (autoSoEnabled) autoShoutout(username);
});

// Surface server NOTICEs (e.g. msg_requires_verified_phone_number, msg_channel_suspended,
// follower/sub-only blocks) so silently-dropped messages have a visible reason in the log.
client.on('notice', (channel, msgid, message) => {
  console.log(`[notice] #${norm(channel)} ${msgid || '?'}: ${message}`);
});

client.on('disconnected', (r) => console.warn('[bot] disconnected:', r));
client.connect().catch((e) => { console.error('[bot] connect failed:', e); process.exit(1); });
