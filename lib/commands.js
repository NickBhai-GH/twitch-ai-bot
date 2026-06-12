'use strict';

const { execFile } = require('child_process');
const store = require('./store');
const variables = require('./variables');
const perms = require('./permissions');
const twitch = require('./twitch');
const moderation = require('./moderation');
const regulars = require('./regulars');
const timers = require('./timers');
const overlay = require('./overlay-client');
const translate = require('./translate');

function fmtDur(s) { s = Math.floor(s || 0); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

// Follower check (for song requests). Cached 10 min to avoid hammering Helix.
const followerCache = new Map();
async function isFollower(userId) {
  if (!userId) return false;
  const c = followerCache.get(userId);
  if (c && Date.now() - c.at < 600000) return c.ok;
  let ok = false;
  try { ok = !!(await twitch.getFollowedAt(userId)); } catch {}
  followerCache.set(userId, { ok, at: Date.now() });
  return ok;
}

// Song requests can be toggled off via ENABLE_SONG_REQUESTS=false in .env.
const srEnabled = () => process.env.ENABLE_SONG_REQUESTS !== 'false';

const cooldowns = new Map(); // commandName -> last used ms

// ---- helpers ----
function parseFlags(tokens) {
  const flags = {};
  const rest = [];
  for (const t of tokens) {
    let m;
    if ((m = /^-cd=(\d+)$/.exec(t))) flags.cooldown = parseInt(m[1], 10);
    else if ((m = /^-p=(\w+)$/.exec(t))) flags.level = m[1].toLowerCase();
    else rest.push(t);
  }
  return { flags, rest };
}

function onCooldown(name, seconds) {
  if (!seconds) return false;
  const last = cooldowns.get(name) || 0;
  if (Date.now() - last < seconds * 1000) return true;
  cooldowns.set(name, Date.now());
  return false;
}

async function runCustom(ctx) {
  const cmds = store.load('commands', {});
  let def = cmds[ctx.name];
  if (!def) {
    // alias lookup
    const found = Object.values(cmds).find((c) => (c.aliases || []).includes(ctx.name));
    if (found) def = found;
  }
  if (!def) return undefined;
  if (ctx.level < perms.required(def.level)) return undefined;
  if (onCooldown(def.name || ctx.name, def.cooldown)) return undefined;
  return variables.resolve(def.response, ctx);
}

// ---- built-in commands ----
const builtins = {
  // --- command management (mods) ---
  async addcom(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const name = (ctx.args[0] || '').replace(/^!/, '').toLowerCase();
    const { flags, rest } = parseFlags(ctx.args.slice(1));
    const response = rest.join(' ');
    if (!name || !response) return `Usage: !addcom !name <response> [-cd=10] [-p=moderator]`;
    const cmds = store.load('commands', {});
    if (cmds[name]) return `!${name} already exists, use !editcom.`;
    cmds[name] = { name, response, level: flags.level || 'everyone', cooldown: flags.cooldown || 5, aliases: [] };
    store.save('commands', cmds);
    return `Added !${name}`;
  },
  async editcom(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const name = (ctx.args[0] || '').replace(/^!/, '').toLowerCase();
    const { flags, rest } = parseFlags(ctx.args.slice(1));
    const cmds = store.load('commands', {});
    if (!cmds[name]) return `!${name} doesn't exist.`;
    if (rest.length) cmds[name].response = rest.join(' ');
    if (flags.level) cmds[name].level = flags.level;
    if (flags.cooldown != null) cmds[name].cooldown = flags.cooldown;
    store.save('commands', cmds);
    return `Edited !${name}`;
  },
  async delcom(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const name = (ctx.args[0] || '').replace(/^!/, '').toLowerCase();
    const cmds = store.load('commands', {});
    if (!cmds[name]) return `!${name} doesn't exist.`;
    delete cmds[name];
    store.save('commands', cmds);
    return `Deleted !${name}`;
  },
  async commands(ctx) {
    const cmds = Object.keys(store.load('commands', {}));
    return cmds.length ? `Commands: ${cmds.map((c) => '!' + c).join(' ')}` : 'No custom commands yet.';
  },

  // --- info (everyone) ---
  async uptime() {
    const s = await twitch.getStream();
    if (!s || !s.started_at) return 'Stream is offline.';
    return `Live for ${await variables.resolve('$(uptime)', { tags: {}, args: [], channelLogin: '' })}`;
  },
  async game() {
    const c = await twitch.getChannelInfo();
    return c ? `Current game: ${c.game_name || 'n/a'}` : 'Could not fetch game.';
  },
  async title() {
    const c = await twitch.getChannelInfo();
    return c ? `Title: ${c.title || 'n/a'}` : 'Could not fetch title.';
  },
  async followage(ctx) {
    return variables.resolve('$(followage)', ctx);
  },
  // --- live IRL feed bitrate (everyone; 8s global cooldown since it SSH-samples the VPS) ---
  async bitrate(ctx) {
    if (onCooldown('bitrate', 8)) return; // silent during cooldown (avoids SSH spam)
    const line = await new Promise((resolve) => {
      execFile('bash', [`${process.env.HOME}/stream-tools/feed-kbps.sh`], { timeout: 12000 }, (err, stdout) => {
        if (err && !stdout) return resolve('📶 couldn\'t reach the stream server to check bitrate.');
        resolve((stdout || '').trim() || '📶 couldn\'t read the bitrate.');
      });
    });
    return line;
  },

  // --- translate (everyone) ---
  async translate(ctx) {
    if (onCooldown('translate', 4)) return; // light global cooldown (each call hits Ollama)
    const text = ctx.args.join(' ').trim();
    if (!text) return 'Usage: !tr <text> — translates it to English';
    try {
      const out = translate.clean(await translate.translate(text), 320);
      return out ? `🌐 ${out}` : `@${ctx.tags.username} couldn't translate that.`;
    } catch {
      return `@${ctx.tags.username} the translator is offline right now.`;
    }
  },

  // --- quotes ---
  async quote(ctx) {
    const quotes = store.load('quotes', []);
    const sub = (ctx.args[0] || '').toLowerCase();
    if (sub === 'add') {
      if (ctx.level < perms.LEVELS.moderator) return;
      const text = ctx.args.slice(1).join(' ');
      if (!text) return 'Usage: !quote add <text>';
      quotes.push({ text, by: ctx.tags.username, date: new Date().toISOString().slice(0, 10) });
      store.save('quotes', quotes);
      return `Quote #${quotes.length} added.`;
    }
    if (sub === 'del') {
      if (ctx.level < perms.LEVELS.moderator) return;
      const n = parseInt(ctx.args[1], 10);
      if (!n || !quotes[n - 1]) return 'Usage: !quote del <number>';
      quotes.splice(n - 1, 1);
      store.save('quotes', quotes);
      return `Quote #${n} deleted.`;
    }
    if (!quotes.length) return 'No quotes yet.';
    const idx = parseInt(sub, 10);
    const q = !Number.isNaN(idx) ? quotes[idx - 1] : quotes[Math.floor(Math.random() * quotes.length)];
    if (!q) return `No quote #${sub}.`;
    const n = quotes.indexOf(q) + 1;
    return `#${n}: "${q.text}" [${q.date}]`;
  },

  // --- shoutout (mods) ---
  async so(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const login = (ctx.args[0] || '').replace(/^@/, '').toLowerCase();
    if (!login) return 'Usage: !so @user';
    const u = await twitch.getUserByLogin(login);
    if (!u) return `Couldn't find ${login}.`;
    if (twitch.hasScope('moderator:manage:shoutouts')) {
      try { await twitch.shoutout(u.id); } catch {}
    }
    return `Go show ${u.display_name} some love over at twitch.tv/${u.login} 💜`;
  },

  // --- vanish: anyone times themselves out for 1s so their messages disappear ---
  async vanish(ctx) {
    const userId = ctx.tags['user-id'];
    if (!userId || !twitch.hasScope('moderator:manage:banned_users')) return;
    try { await twitch.timeout(userId, 1, 'vanish'); } catch {}
    return; // no chat output — the point is to disappear
  },

  // --- moderation control (mods) ---
  async permit(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const login = (ctx.args[0] || '').replace(/^@/, '').toLowerCase();
    if (!login) return 'Usage: !permit @user [seconds]';
    const secs = parseInt(ctx.args[1], 10) || moderation.getFilters().links.permitSeconds;
    moderation.permit(login, secs);
    return `@${login} you can post one link in the next ${secs}s.`;
  },
  async trust(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const login = (ctx.args[0] || '').replace(/^@/, '').toLowerCase();
    if (!login) return 'Usage: !trust @user';
    moderation.addTrusted(login);
    return `@${login} is now trusted — exempt from auto-mod. 🟢`;
  },
  async untrust(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const login = (ctx.args[0] || '').replace(/^@/, '').toLowerCase();
    if (!login) return 'Usage: !untrust @user';
    moderation.removeTrusted(login);
    return `@${login} removed from the trusted list.`;
  },
  async trusted(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const list = moderation.getTrusted();
    return list.length ? `Trusted (${list.length}): ${list.join(', ')}` : 'No trusted users yet.';
  },
  async lenient(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const login = (ctx.args[0] || '').replace(/^@/, '').toLowerCase();
    if (!login) return `Usage: !lenient @user. ${moderation.getLenient().length ? 'Lenient: ' + moderation.getLenient().join(', ') : 'No lenient users yet.'}`;
    moderation.addLenient(login);
    return `@${login} is now lenient — moderated, but with more freedom (spam/format + AI judge skipped; hard slurs/injection/links still apply). 🟡`;
  },
  async unlenient(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const login = (ctx.args[0] || '').replace(/^@/, '').toLowerCase();
    if (!login) return 'Usage: !unlenient @user';
    moderation.removeLenient(login);
    return `@${login} removed from the lenient list (back to normal moderation).`;
  },

  // --- harassment / suspect controls (mods) ---
  async suspects(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const list = moderation.getSuspects();
    return list.length ? `Flagged (${list.length}): ${list.join(', ')}` : 'No flagged accounts.';
  },
  async unsuspect(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const login = (ctx.args[0] || '').replace(/^@/, '').toLowerCase();
    if (!login) return 'Usage: !unsuspect @user';
    moderation.unmarkSuspect(login);
    return `@${login} un-flagged — back to normal moderation.`;
  },
  async checkname(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const name = (ctx.args[0] || '').replace(/^@/, '');
    if (!name) return 'Usage: !checkname <username>';
    return moderation.screenUsername(name)
      ? `"${name}" WOULD be flagged as a harassment username. 🚫`
      : `"${name}" looks fine. ✅`;
  },
  async regular(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const login = (ctx.args[0] || '').replace(/^@/, '').toLowerCase();
    if (!login) return 'Usage: !regular @user';
    const s = regulars.stats(ctx.channelLogin, login);
    if (!s) return `@${login} has no history here yet.`;
    return `@${login}: ${s.n} msgs over ${s.days} day(s) — ${regulars.isRegular(ctx.channelLogin, login) ? 'REGULAR ✅ (gets timeout, not ban)' : `not yet a regular (needs ${regulars.THRESHOLD} msgs / ${regulars.MIN_DAYS} days)`}`;
  },

  async modset(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const path = ctx.args[0];
    let val = ctx.args[1];
    if (!path || val == null) return 'Usage: !modset caps.enabled off  (or a number)';
    if (val === 'on' || val === 'true') val = true;
    else if (val === 'off' || val === 'false') val = false;
    else if (/^\d+$/.test(val)) val = parseInt(val, 10);
    moderation.setFilter(path, val);
    return `Set ${path} = ${val}`;
  },

  // --- song requests (followers & up) ---
  async sr(ctx) {
    if (!srEnabled()) return `@${ctx.tags.username} song requests are turned off right now.`;
    // subs/vips/mods/broadcaster (level>=1) pass; everyone else must be a follower
    if (ctx.level < perms.LEVELS.subscriber && !(await isFollower(ctx.tags['user-id']))) {
      return `@${ctx.tags.username} only followers can request songs — smash that follow and try again!`;
    }
    const query = ctx.args.join(' ').trim();
    if (!query) return 'Usage: !sr <song name or YouTube link>';
    const r = await overlay.queueAdd(query, ctx.tags.username, ctx.tags['display-name'] || ctx.tags.username);
    if (!r) return `@${ctx.tags.username} the song queue is unavailable right now.`;
    if (!r.ok) return `@${ctx.tags.username} ${r.error}`;
    return `Added "${r.title}" (${fmtDur(r.duration)}) — #${r.pos} in the queue`;
  },
  async queue(ctx) {
    if (!srEnabled()) return;
    const items = await overlay.queueList();
    if (!items.length) return 'Queue is empty — add a song with !sr <song>';
    const top = items.slice(0, 4).map((i) => `${i.pos}. ${i.title} (${i.by})`).join('  |  ');
    return `Up next: ${top}${items.length > 4 ? `  …(+${items.length - 4} more)` : ''}`;
  },
  async wrongsong(ctx) {
    if (!srEnabled()) return;
    const r = await overlay.queueWrongsong(ctx.tags.username);
    return r && r.ok ? `Removed your request: ${r.title}` : `@${ctx.tags.username} you have nothing in the queue.`;
  },
  async next(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    overlay.queueSkip(); // tells the jukebox to skip current
    return '⏭ Skipping to the next song…';
  },
  async removesong(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const r = await overlay.queueRemove(parseInt(ctx.args[0], 10));
    return r && r.ok ? `Removed: ${r.title}` : 'Usage: !removesong <queue number>';
  },
  async clearqueue(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    overlay.queueClear();
    return 'Cleared the song queue.';
  },

  // --- timers (mods) ---
  async addtimer(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const name = (ctx.args[0] || '').toLowerCase();
    const interval = parseInt(ctx.args[1], 10);
    const message = ctx.args.slice(2).join(' ');
    if (!name || !interval || !message) return 'Usage: !addtimer <name> <seconds> <message>';
    const t = store.load('timers', []);
    const existing = t.find((x) => x.name === name);
    if (existing) Object.assign(existing, { intervalSec: interval, message });
    else t.push({ name, intervalSec: interval, message, minMessages: 3, enabled: true });
    store.save('timers', t);
    timers.reload();
    return `Timer "${name}" set every ${interval}s.`;
  },
  async deltimer(ctx) {
    if (ctx.level < perms.LEVELS.moderator) return;
    const name = (ctx.args[0] || '').toLowerCase();
    let t = store.load('timers', []);
    if (!t.find((x) => x.name === name)) return `No timer "${name}".`;
    t = t.filter((x) => x.name !== name);
    store.save('timers', t);
    timers.reload();
    return `Timer "${name}" removed.`;
  },
};

// Aliases for built-in commands.
const BUILTIN_ALIASES = { songrequest: 'sr', request: 'sr', songs: 'queue', sq: 'queue', skipsong: 'next', skip: 'next', kbps: 'bitrate', br: 'bitrate', bps: 'bitrate', tr: 'translate', trans: 'translate' };

// Returns a string to say, or undefined for no reply.
async function handle(ctx) {
  const fn = builtins[BUILTIN_ALIASES[ctx.name] || ctx.name];
  if (fn) return fn(ctx);
  return runCustom(ctx);
}

module.exports = { handle, builtins };
