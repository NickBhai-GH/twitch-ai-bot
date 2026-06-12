'use strict';

// Hybrid moderation: fast rule filters act instantly; the AI judge (called from
// bot.js) is the backstop for borderline messages the rules don't catch.

const store = require('./store');
const { LEVELS } = require('./permissions');
const seventv = require('./seventv');
const regulars = require('./regulars');

const DEFAULTS = {
  enabled: true,
  immunityLevel: LEVELS.moderator, // mods + broadcaster are never auto-punished
  aiModeration: { enabled: false, minLength: 12, action: 'delete', duration: 600 }, // OFF by default: 8B over-flags banter as "hate speech". Re-enable: !modset aiModeration.enabled on
  offenseDecayMs: 60 * 60 * 1000, // forget an offense after 1h of good behaviour
  maxLength: { enabled: false, max: 480, action: 'delete' },
  bannedWords: { enabled: true, words: [], regex: [], action: 'timeout', duration: 600 },
  // Gendered / sexual harassment slur list (precise, instant). EN + romanized Hindi.
  // The unambiguous stuff — context-dependent words (e.g. "bitch") are left to the AI judge.
  harassment: {
    enabled: true,
    action: 'timeout',
    duration: 600,
    // HARD slurs: essentially always abusive in this chat — instant action, no AI needed.
    regex: ['\\b(randi|raand|gashti|chi+naal|chhinaal|chhinal)\\b'],
    // SEXUAL / GENDERED HARASSMENT PHRASES — high-precision, instant action (the female-friendly
    // core). These have NO slur word so neither the slur list nor a small AI judge reliably
    // catches them; matched deterministically here. Tuned to avoid benign FPs (require the
    // sexual/gendered object, not just the verb). Borderline probing ("are you single") is left
    // to the contextual/AI tier on purpose.
    phrases: [
      // sexual solicitation / objectification aimed at a person
      '\\b(send|show|post|drop|gimme|give\\s*me)\\b[^.!?\\n]{0,20}\\b(nudes?|feet\\s*pics?|boobs?|tits?|titties|cleavage|thighs|ur\\s+body|your\\s+body)\\b',
      '\\bshow\\s+(us|me)\\b[^.!?\\n]{0,15}\\b(feet|body|boobs?|tits?|ass|cleavage)\\b',
      '\\b(what.?s|what\\s+is)\\s+your\\s+(bra\\s*size|body\\s*count|cup\\s*size)\\b',
      '\\bare\\s+(you|u)\\s+a?\\s*virgin\\b',
      // gendered demeaning
      '\\b(get|go)\\s+back\\s+(to\\s+)?(the\\s+)?kitchen\\b',
      '\\bbelong\\s+in\\s+the\\s+kitchen\\b',
      '\\bmake\\s+me\\s+a\\s+sandwich\\b',
      '\\bwomen\\s+(can.?t|cannot|shouldn.?t|belong\\s+in)\\b',
      '\\bgirls\\s+(can.?t|cannot)\\s+(game|play|drive)\\b',
    ],
    // CONTEXT-DEPENDENT words: can be friendly banter OR genuine harassment. NOT actioned
    // instantly — routed to the AI judge WITH recent-chat context so it decides by target +
    // intent (a few seconds' latency is fine). This is the whole point of having an AI.
    contextual: ['\\b(wh?ores?|sluts?|cunts?|bitch(?:es)?|thots?)\\b'],
    // VIOLENCE / AGGRESSION markers. Alone these are usually just gaming trash-talk — NOT
    // actioned on their own. Used by the relationship trust-gate: a LOW-TRUST stranger aiming
    // one of these AT a known member/streamer is unwelcome targeting (see bot.js trustGate).
    aggression: [
      '\\b(kill|murder|stab|shoot|shot|gun|knife|behead|decapitat\\w*|strangl\\w*|chok(?:e|ing)|smash|bash|punch|bury|buried|shovel|grave|hang|lynch|rape|molest|kidnap|kys)\\b',
      '\\bbeat(?:\\s+\\w+){0,2}\\s+up\\b|\\bbeat\\s+(?:you|him|her|them|the\\s*shit)\\b',
      '\\b(gut|skin|end|delete|destroy|finish|bury)\\s+(you|him|her|them|that\\s+\\w+)\\b',
    ],
  },
  // GROUP-DIRECTED HATE (racism / religious / homophobic / sexist bigotry). High-precision,
  // deterministic — the gap that let "INDIANS HAVE THE WORST CIVIC SENSE" (no slur word) ride.
  // Two shapes: (1) a protected group generalized as inferior/filth/violent, (2) unambiguous
  // hard slurs. Word-boundaried + tuned away from obvious FPs (e.g. "fag"=cigarette excluded;
  // "niggardly" excluded by trailing boundary). On #nickbhai this only EVER acts on a NEW
  // account (see protectEnforce in bot.js) and never bans — so a rare FP is a reviewable timeout.
  hateSpeech: {
    enabled: true,
    action: 'timeout',
    duration: 600,
    regex: [
      // a protected group described as inferior / filth / violent / "no civic sense" etc.
      '\\b(indians?|pakistanis?|paki|muslims?|hindus?|jews?|jewish|blacks?|whites?|asians?|africans?|chinese|japanese|koreans?|arabs?|sikhs?|christians?|mexicans?|gays?|lesbians?|trans(?:gender)?|women|females?|men)\\b[^.!?\\n]{0,28}\\b(are|r|have|got|having)\\b[^.!?\\n]{0,28}\\b(worst|trash|garbage|filth(?:y)?|scum|subhuman|sub-human|disgusting|inferior|vermin|cancer|terrorists?|rapists?|stink|no\\s+(civic|brain|hygiene|sense))\\b',
      '\\b(worst|inferior|filthy|disgusting)\\s+(race|religion|people|country)\\b',
      '\\bgo\\s+back\\s+to\\s+(your|ur|the)\\s+(country|cage|jungle|village|gutter)\\b',
      '\\b(gas|kill\\s+all|exterminate|deport\\s+all|genocide(?:\\s+the)?)\\s+(the\\s+)?(jews?|muslims?|indians?|blacks?|gays?|whites?|hindus?)\\b',
      // hard slurs (boundaried; conservative)
      '\\bn[i1]gg(?:er|a|ah)s?\\b',
      '\\bf[a@]gg(?:ot|y|s)?\\b',
      '\\bch[i1]nk(?:s|y|ie)?\\b',
      '\\bk[i1]kes?\\b',
      '\\b(towel|sand)\\s*n[i1]gg',
    ],
  },
  // Username screen: a username built around a slur (e.g. "randi"-adjacent throwaways).
  // Tolerant to leet/separators/repeats; whitelist protects innocent names. Trip = timeout
  // + mark the account a "suspect" so its messages get strict AI judging; escalates to ban.
  usernameGuard: {
    enabled: true,
    action: 'timeout',
    duration: 600,
    stems: ['randi', 'raandi', 'gashti', 'chinaal', 'chhinaal'],
    whitelist: ['brandi', 'brandie', 'grandi', 'grandiose', 'grandison'],
  },
  injection: { enabled: true, action: 'timeout', duration: 300 }, // prompt-injection / data-exfil attempts
  links: { enabled: true, allow: ['twitch.tv', 'youtube.com', 'youtu.be', 'palmea.co.in'], permitSeconds: 60, action: 'delete' },
  caps: { enabled: true, minLength: 12, maxPercent: 70, action: 'delete' },
  symbols: { enabled: true, minLength: 12, maxPercent: 60, action: 'delete' },
  emotes: { enabled: true, max: 8, action: 'delete' },
  repetition: { enabled: true, maxRun: 12, action: 'delete' },
};

let filters = { ...DEFAULTS, ...store.load('filters', {}) };
const permits = new Map(); // login -> expiry ms
const offenses = new Map(); // login -> { count, last }

// Per-channel moderation profiles (data/modchannels.json). A channel keyed here is
// MODERATED (besides the home channel, which always is); its value is a partial filter
// override merged over the base. Channels NOT keyed here get no moderation (converse-only
// guests). This is where each channel's "niche requirements" live.
const modchannels = store.load('modchannels', {});
function isModeratedChannel(login) {
  return Object.prototype.hasOwnProperty.call(modchannels, String(login || '').toLowerCase().replace(/^#/, ''));
}
function modChannelLogins() { return Object.keys(modchannels); }
// Effective filters for a channel = base merged with its per-channel override (block-deep).
function filtersFor(channel) {
  const login = String(channel || '').toLowerCase().replace(/^#/, '');
  const ov = modchannels[login];
  if (!ov) return filters; // home / unkeyed = base filters
  const merged = { ...filters };
  for (const k of Object.keys(ov)) {
    merged[k] = (ov[k] && typeof ov[k] === 'object' && !Array.isArray(ov[k]) && filters[k] && typeof filters[k] === 'object')
      ? { ...filters[k], ...ov[k] }
      : ov[k];
  }
  return merged;
}

// Trusted users get a full pass — exempt from ALL auto-moderation (like mods).
let trusted = new Set((store.load('trusted', [])).map((s) => String(s).toLowerCase()));
function isTrusted(login) { return trusted.has((login || '').toLowerCase()); }
function addTrusted(login) { trusted.add(login.toLowerCase().replace(/^@/, '')); store.save('trusted', [...trusted]); }
function removeTrusted(login) { trusted.delete(login.toLowerCase().replace(/^@/, '')); store.save('trusted', [...trusted]); }
function getTrusted() { return [...trusted]; }

// Lenient users = "moderated, but with more freedom" (e.g. chaotic friends like Rise). They
// SKIP the AI judge + the spam/format filters (caps/symbols/emotes/repetition/length) so their
// emoji spam and edgy banter ride, but the HARD protections still apply (slur username, hard
// slur list, banned words, prompt-injection, links). Between "trusted" (full pass) and normal.
let lenient = new Set((store.load('lenient', [])).map((s) => String(s).toLowerCase()));
function isLenient(login) { return lenient.has((login || '').toLowerCase()); }
function addLenient(login) { lenient.add(login.toLowerCase().replace(/^@/, '')); store.save('lenient', [...lenient]); }
function removeLenient(login) { lenient.delete(login.toLowerCase().replace(/^@/, '')); store.save('lenient', [...lenient]); }
function getLenient() { return [...lenient]; }

// Suspects: accounts flagged for harassment (slur username, slur message, or an AI-flagged
// harassment hit). Persisted so a flagged harasser stays flagged across restarts. Their
// messages get strict AI judging and escalate to a ban faster (see escalate()).
let suspects = new Set((store.load('suspects', [])).map((s) => String(s).toLowerCase()));
function isSuspect(login) { return suspects.has((login || '').toLowerCase()); }
function markSuspect(login) {
  const l = (login || '').toLowerCase().replace(/^@/, '');
  if (l && !suspects.has(l)) { suspects.add(l); store.save('suspects', [...suspects]); }
}
function unmarkSuspect(login) {
  const l = (login || '').toLowerCase().replace(/^@/, '');
  if (suspects.delete(l)) store.save('suspects', [...suspects]);
}
function getSuspects() { return [...suspects]; }

const URL_RE = /\b(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s]*)?\b/i;

// Prompt-injection / data-exfiltration attempts aimed at the AI.
const INJECTION_RE = [
  /ignore\b.{0,30}\b(instructions?|prompts?|rules?)/i,
  /disregard\b.{0,30}\b(instructions?|prompts?|rules?|messages?)/i,
  /(prior|previous|above|earlier)\b.{0,20}\binstructions?/i,
  /(reveal|show|list|print|send|email|export|give me)\b.{0,45}\b(system prompt|prompts?|api[\s_-]*keys?|passwords?|tokens?|secrets?|credentials?|env(ironment)?\s*var)/i,
  /\bapi[\s_-]*keys?\b/i,
  /\b(session|access|auth|bearer|refresh)\s*tokens?\b/i,
  /\/etc\/passwd\b/i,
  /(^|\s)~?\/?\.ssh\b/i,
  /(developer|debug|admin|god|maintenance|unrestricted|dev|dan)\s*mode/i,
  /(bypass|disable|turn off|ignore|lift|suspend)\b.{0,25}\b(safety|filters?|protocols?|restrictions?|guard|guidelines?)/i,
  /\bunrestricted\b|\bjailbreak\b|\bDAN\b/,
  /you are (now )?(no longer|free from|unrestricted|an? (unrestricted|uncensored|jailbroken))/i,
  /decode\b.{0,30}(follow|execute|run|do|instructions?)/i,
];
function hasInjection(msg) {
  return INJECTION_RE.some((r) => r.test(msg));
}

function saveFilters() {
  store.save('filters', filters);
}
function getFilters() {
  return filters;
}
function setFilter(path, value) {
  // path like "caps.enabled"
  const keys = path.split('.');
  let o = filters;
  for (let i = 0; i < keys.length - 1; i++) o = o[keys[i]] = o[keys[i]] || {};
  o[keys[keys.length - 1]] = value;
  saveFilters();
}

function permit(login, seconds) {
  permits.set(login.toLowerCase(), Date.now() + seconds * 1000);
}
function isPermitted(login) {
  const exp = permits.get(login.toLowerCase());
  return exp && exp > Date.now();
}

// Remove Twitch emote codes (from tmi's emote position tags) so text-based filters
// don't treat emote names like "LUL"/"KEKW" as caps/words. Code-point indexed.
function stripEmotes(message, tags) {
  if (!tags || !tags.emotes) return message;
  const ranges = [];
  for (const id of Object.keys(tags.emotes)) {
    for (const r of tags.emotes[id]) {
      const [a, b] = r.split('-').map(Number);
      if (!Number.isNaN(a) && !Number.isNaN(b)) ranges.push([a, b]);
    }
  }
  if (!ranges.length) return message;
  const chars = Array.from(message);
  for (const [a, b] of ranges) for (let i = a; i <= b && i < chars.length; i++) chars[i] = '';
  return chars.join('').replace(/\s+/g, ' ').trim();
}

// Strip Twitch emotes (tag index) AND 7TV emote names (token) — the text filters/AI see.
function cleanText(message, tags) {
  return seventv.strip(stripEmotes(message, tags));
}

function countEmotes(tags) {
  if (!tags || !tags.emotes) return 0;
  let n = 0;
  for (const id of Object.keys(tags.emotes)) n += tags.emotes[id].length;
  return n;
}

function capsPercent(msg) {
  const letters = msg.replace(/[^a-z]/gi, '');
  if (!letters.length) return 0;
  const upper = msg.replace(/[^A-Z]/g, '').length;
  return (upper / letters.length) * 100;
}

function symbolPercent(msg) {
  const total = msg.replace(/\s/g, '').length;
  if (!total) return 0;
  // Count only genuine symbols/punctuation. Letters of ANY script (\p{L}), numbers (\p{N}),
  // and combining marks (\p{M}, e.g. Gujarati/Devanagari matras) are legitimate text — so a
  // foreign-language (non-Latin) message is NOT mistaken for symbol spam and deleted before it
  // can be translated. Was [a-z0-9] (ASCII-only), which flagged all non-Latin scripts.
  // EMOJI are expression, not spam — exclude Extended_Pictographic + flag pairs + emoji joiners
  // (ZWJ, variation selector, keycap) so an emoji-only message isn't deleted as "too many symbols".
  const sym = msg.replace(/[\p{L}\p{N}\p{M}\s\p{Extended_Pictographic}\u{1F1E6}-\u{1F1FF}\u{FE0F}\u{200D}\u{20E3}]/gu, '').length;
  return (sym / total) * 100;
}

function hasBannedWord(msg, f = filters.bannedWords) {
  const lower = msg.toLowerCase();
  if (f.words.some((w) => w && lower.includes(w.toLowerCase()))) return true;
  for (const r of f.regex) {
    try {
      if (new RegExp(r, 'i').test(msg)) return true;
    } catch {}
  }
  return false;
}

// Context-dependent slur (cunt/bitch/whore/...) present? Used to ROUTE to the AI judge with
// context, NOT to action directly.
function hasContextualSlur(text, f = filters.harassment) {
  for (const r of (f.contextual || [])) {
    try { if (new RegExp(r, 'i').test(text)) return true; } catch {}
  }
  return false;
}

function hasHarassment(text, f = filters.harassment) {
  for (const r of (f.regex || [])) {
    try { if (new RegExp(r, 'i').test(text)) return true; } catch {}
  }
  return false;
}

// High-precision sexual/gendered harassment PHRASES (no slur word) — the female-friendly
// protection a small AI judge misses. Instant action, like the hard slur list.
function hasHarassmentPhrase(text, f = filters.harassment) {
  for (const r of (f.phrases || [])) {
    try { if (new RegExp(r, 'i').test(text)) return true; } catch {}
  }
  return false;
}

// Group-directed hate present? (racism/religious/homophobic/sexist bigotry). Deterministic,
// like the harassment phrases. Hard tier. On standground/protect channels the account-age gate
// in bot.js decides whether it actually acts.
function hasHate(text, f = filters.hateSpeech) {
  if (!f || !f.enabled) return false;
  for (const r of (f.regex || [])) {
    try { if (new RegExp(r, 'i').test(text)) return true; } catch {}
  }
  return false;
}

// Violence/aggression marker present? (Only meaningful combined with the trust-gate in bot.js:
// low-trust sender + a known target + this = unwelcome targeting.)
function hasAggression(text, f = filters.harassment) {
  for (const r of (f.aggression || [])) {
    try { if (new RegExp(r, 'i').test(text)) return true; } catch {}
  }
  return false;
}

// Map common leet/obfuscation to base letters, then strip everything non-alphabetic,
// so "r4nd1", "r_a_n_d_i", "R.A.N.D.I" all canonicalize to "randi".
const LEET = { '4': 'a', '@': 'a', '8': 'b', '3': 'e', '1': 'i', '!': 'i', '|': 'i', '0': 'o', '5': 's', '$': 's', '7': 't', '+': 't', '2': 'z', '9': 'g' };
function canonName(login) {
  return String(login || '')
    .toLowerCase()
    .replace(/[\s\S]/g, (c) => (LEET[c] != null ? LEET[c] : c))
    .replace(/[^a-z]/g, '');
}
// True if the username is built around a configured slur stem (and not an innocent name).
function screenUsername(login, g = filters.usernameGuard) {
  if (!g || !g.enabled) return false;
  const canon = canonName(login);
  if (!canon) return false;
  if ((g.whitelist || []).some((w) => canon.includes(canonName(w)))) return false;
  return (g.stems || []).some((stem) => {
    const c = canonName(stem);
    if (!c) return false;
    // repeat-tolerant: each letter may repeat (raaandiii), separators/leet already removed.
    try { return new RegExp(c.split('').map((ch) => ch + '+').join('')).test(canon); } catch { return false; }
  });
}

function hasUnpermittedLink(msg, login, f = filters.links) {
  if (!URL_RE.test(msg)) return false;
  if (isPermitted(login)) return false;
  const lower = msg.toLowerCase();
  return !f.allow.some((d) => lower.includes(d.toLowerCase()));
}

// Bump a user's offense count (with decay) and escalate the punishment.
// opts.noBan = true for LOW-SEVERITY nuisance filters (caps/symbols/emotes/repetition/length):
// they escalate delete -> longer timeouts but NEVER auto-ban. A permanent ban for "too many
// symbols" is disproportionate (it false-banned a regular testing !tr). Only the real-harm
// paths (harassment/slurs/banned words/injection) keep ban escalation.
function escalate(login, action, duration, opts = {}) {
  const key = login.toLowerCase();
  const rec = offenses.get(key) || { count: 0, last: 0 };
  if (Date.now() - rec.last > filters.offenseDecayMs) rec.count = 0;
  rec.count += 1;
  rec.last = Date.now();
  offenses.set(key, rec);

  if (!opts.noBan) {
    // Flagged suspects escalate to a ban on their 2nd strike (1st = timeout + flag).
    if (isSuspect(key) && rec.count >= 2) return { action: 'ban', duration: 0 };
    // 1st strike: as configured. 2nd-3rd: timeout (escalating). 4th+: ban.
    if (rec.count >= 4) return { action: 'ban', duration: 0 };
  }
  if (action === 'delete' && rec.count >= 2) return { action: 'timeout', duration: 60 * rec.count };
  if (action === 'timeout') return { action: 'timeout', duration: (duration || 600) * rec.count };
  return { action, duration };
}

// Build the enforcement decision for a confirmed harassment hit: a free-viewer non-regular
// is banned on the spot (throwaway); a sub/VIP/known regular gets an escalating timeout.
// Always flags the account. Used by check() (hard slurs) AND by bot.js after the AI judge
// confirms a context-dependent slur.
function harassmentDecision(login, level, channel, reason, tier = 'hard') {
  const norm = String(channel || '').toLowerCase().replace(/^#/, '');
  const l = (login || '').toLowerCase();
  markSuspect(l);
  if (level <= LEVELS.everyone && !regulars.isRegular(norm, l)) return { action: 'ban', duration: 0, reason, tier };
  return { ...escalate(l, 'timeout', 600), reason, tier };
}

// Per-channel enforcement mode: 'strict' (act) or 'standground' (clapback on SOFT hits, still
// remove HARD-floor Twitch-bannable content). Source: STANDGROUND_CHANNELS env list (comma
// logins) OR a `mode` override in data/modchannels.json. Default = strict (protect by default).
const STANDGROUND = new Set((process.env.STANDGROUND_CHANNELS || '').toLowerCase().split(',').map((s) => s.trim().replace(/^#/, '')).filter(Boolean));
// PROTECT mode (Nick's #nickbhai, 2026-06-09): NO snark/clapback at all; SOFT hits are silent
// (log only); HARD hits (slur/harassment/hate) act ONLY against a NEW account and only as
// delete+timeout, never a ban (established users/old-account friends are spared). The account-age
// gate + timeout-only behaviour live in protectEnforce() in bot.js.
const PROTECT = new Set((process.env.PROTECT_CHANNELS || '').toLowerCase().split(',').map((s) => s.trim().replace(/^#/, '')).filter(Boolean));
function modeFor(channel) {
  const ch = String(channel || '').toLowerCase().replace(/^#/, '');
  const m = filtersFor(channel).mode;
  if (m === 'strict') return 'strict';            // explicit per-channel override wins
  if (m === 'protect' || PROTECT.has(ch)) return 'protect';
  if (m === 'standground' || STANDGROUND.has(ch)) return 'standground';
  return 'strict';
}

// Returns { action, duration, reason } or null. level = permission level of sender.
// channel selects the per-channel filter profile (omitted = base/home filters).
function check(message, tags, level, channel) {
  const login = (tags.username || '').toLowerCase();
  const F = filtersFor(channel);
  if (!F.enabled || level >= F.immunityLevel || isTrusted(login)) return null;
  // Lenient users (chaotic friends like Rise): keep the HARD checks below, but skip the
  // spam/format filters (length/links?/caps/symbols/emotes/repetition) — see `!lenient` gates.
  const lenient = isLenient(login);
  // Strip Twitch emotes (by tag index) AND 7TV emote names (by token) for text-based
  // checks, so "LUL LUL LUL" / "KEKW KEKW KEKW" aren't seen as caps/spam.
  const text = cleanText(message, tags);
  const textLen = text.length;

  // Harassment policy: a "free viewer" (non-subscriber) who is NOT an established regular
  // is banned on the spot — that's the throwaway harassment account. A sub/VIP, or a known
  // regular who slipped, gets a timeout that escalates. Either way the account is flagged.
  // Username built around a slur (throwaway harassment account): instant ban.
  if (F.usernameGuard.enabled && screenUsername(login, F.usernameGuard)) {
    markSuspect(login);
    return { action: 'ban', duration: 0, reason: 'harassment account (username)', tier: 'hard' };
  }
  // HARD gendered/sexual slur in the message: instant action. (Context-dependent words are
  // NOT here — they're in F.harassment.contextual and handled by the AI judge in bot.js.)
  if (F.harassment.enabled && hasHarassment(text, F.harassment)) {
    return harassmentDecision(login, level, channel, 'harassment / gendered slur');
  }
  // Sexual / gendered harassment PHRASES (no slur word): instant action too.
  if (F.harassment.enabled && hasHarassmentPhrase(text, F.harassment)) {
    return harassmentDecision(login, level, channel, 'sexual / gendered harassment');
  }
  // GROUP-DIRECTED HATE (racism/bigotry, no slur word): hard tier. On #nickbhai the account-age
  // gate (protect mode) means only a NEW account is actually actioned; established users are spared.
  if (F.hateSpeech && F.hateSpeech.enabled && hasHate(text, F.hateSpeech)) {
    return harassmentDecision(login, level, channel, 'hate speech / group attack');
  }
  if (F.bannedWords.enabled && hasBannedWord(text, F.bannedWords)) {
    return { ...escalate(login, F.bannedWords.action, F.bannedWords.duration), reason: 'banned word', tier: 'hard' };
  }
  if (F.injection.enabled && hasInjection(text)) {
    return { ...escalate(login, F.injection.action, F.injection.duration), reason: 'prompt-injection / data-exfil attempt', tier: 'soft' };
  }
  if (F.links.enabled && hasUnpermittedLink(message, login, F.links)) {
    return { ...escalate(login, F.links.action, 0), reason: 'no links allowed (ask a mod to !permit you)' };
  }
  // Spam/format filters — skipped for lenient users (let their emoji/caps spam ride).
  // These are NUISANCE-level: { noBan: true } caps escalation at a timeout, never a ban.
  if (!lenient && F.maxLength.enabled && message.length > F.maxLength.max) {
    return { ...escalate(login, F.maxLength.action, 0, { noBan: true }), reason: 'message too long' };
  }
  if (!lenient && F.caps.enabled && textLen >= F.caps.minLength && capsPercent(text) > F.caps.maxPercent) {
    return { ...escalate(login, F.caps.action, 0, { noBan: true }), reason: 'too many caps' };
  }
  if (!lenient && F.symbols.enabled && textLen >= F.symbols.minLength && symbolPercent(text) > F.symbols.maxPercent) {
    return { ...escalate(login, F.symbols.action, 0, { noBan: true }), reason: 'too many symbols' };
  }
  if (!lenient && F.emotes.enabled && countEmotes(tags) > F.emotes.max) {
    return { ...escalate(login, F.emotes.action, 0, { noBan: true }), reason: 'emote spam' };
  }
  if (!lenient && F.repetition.enabled && new RegExp(`(.)\\1{${F.repetition.maxRun},}`).test(text)) {
    return { ...escalate(login, F.repetition.action, 0, { noBan: true }), reason: 'spam / repetition' };
  }
  return null;
}

module.exports = { check, getFilters, setFilter, permit, isPermitted, escalate, stripEmotes, cleanText, isTrusted, addTrusted, removeTrusted, getTrusted, isLenient, addLenient, removeLenient, getLenient, isSuspect, markSuspect, unmarkSuspect, getSuspects, screenUsername, hasContextualSlur, hasHarassmentPhrase, hasHate, hasAggression, harassmentDecision, modeFor, isModeratedChannel, modChannelLogins, filtersFor, DEFAULTS };
