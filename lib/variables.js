'use strict';

// Fossabot-style $(...) variables for command responses.
// ctx = { tags, channelLogin, args, commandName, store, twitch }

const twitch = require('./twitch');

function fmtDuration(ms) {
  const s = Math.floor(ms / 1000);
  const d = Math.floor(s / 86400);
  const h = Math.floor((s % 86400) / 3600);
  const m = Math.floor((s % 3600) / 60);
  const parts = [];
  if (d) parts.push(d + 'd');
  if (h) parts.push(h + 'h');
  if (m || (!d && !h)) parts.push(m + 'm');
  return parts.join(' ');
}

function displayName(tags) {
  return tags['display-name'] || tags.username || 'friend';
}

async function resolveOne(token, ctx) {
  const [name, ...rest] = token.split(/\s+/);
  const arg = rest.join(' ');
  switch (name.toLowerCase()) {
    case 'user':
    case 'sender':
    case 'sendername':
      return displayName(ctx.tags);
    case 'touser': {
      const t = ctx.args[0] ? ctx.args[0].replace(/^@/, '') : '';
      return t || displayName(ctx.tags);
    }
    case 'channel':
      return ctx.channelLogin;
    case 'args':
      return ctx.args.join(' ');
    case 'count': {
      const counters = ctx.store.load('counters', {});
      const key = ctx.commandName || 'global';
      counters[key] = (counters[key] || 0) + 1;
      ctx.store.save('counters', counters);
      return String(counters[key]);
    }
    case 'uptime': {
      const s = await twitch.getStream();
      if (!s || !s.started_at) return 'offline';
      return fmtDuration(Date.now() - new Date(s.started_at).getTime());
    }
    case 'game': {
      const c = await twitch.getChannelInfo();
      return (c && c.game_name) || 'unknown';
    }
    case 'title': {
      const c = await twitch.getChannelInfo();
      return (c && c.title) || '';
    }
    case 'followage': {
      const targetLogin = (ctx.args[0] ? ctx.args[0].replace(/^@/, '') : ctx.tags.username).toLowerCase();
      const u = await twitch.getUserByLogin(targetLogin);
      if (!u) return "couldn't find that user";
      const at = await twitch.getFollowedAt(u.id);
      if (!at) return `${u.display_name} isn't following`;
      return `${u.display_name} has followed for ${fmtDuration(Date.now() - new Date(at).getTime())}`;
    }
    case 'random': {
      const lo = parseInt(rest[0], 10) || 0;
      const hi = parseInt(rest[1], 10) || 100;
      return String(Math.floor(Math.random() * (hi - lo + 1)) + lo);
    }
    default: {
      // $(1), $(2)... positional args
      const idx = parseInt(name, 10);
      if (!Number.isNaN(idx) && idx > 0) return ctx.args[idx - 1] || '';
      return ''; // unknown variable
    }
  }
}

async function resolve(template, ctx) {
  const re = /\$\(([^)]+)\)/g;
  let out = '';
  let last = 0;
  let m;
  while ((m = re.exec(template))) {
    out += template.slice(last, m.index);
    try {
      out += await resolveOne(m[1].trim(), ctx);
    } catch (e) {
      out += '';
    }
    last = m.index + m[0].length;
  }
  out += template.slice(last);
  return out.replace(/\s+/g, ' ').trim();
}

module.exports = { resolve };
