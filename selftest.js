'use strict';

// Offline test of the pure logic (no Twitch, no network). Verifies permissions,
// moderation rules, variable resolution, and the command engine.
// Run: node selftest.js

require('dotenv').config();
const perms = require('./lib/permissions');
const moderation = require('./lib/moderation');
const variables = require('./lib/variables');
const commands = require('./lib/commands');
const store = require('./lib/store');

let pass = 0, fail = 0;
function ok(name, cond) {
  if (cond) { pass++; console.log('  PASS ' + name); }
  else { fail++; console.log('  FAIL ' + name); }
}
const noop = () => {};
const ctx = (over) => ({ args: [], tags: {}, level: 0, channelLogin: 'streamer', store, say: noop, ...over });

(async () => {
  console.log('\n[permissions]');
  ok('broadcaster', perms.levelOf({ username: 'streamer', badges: {} }, 'streamer') === perms.LEVELS.broadcaster);
  ok('moderator', perms.levelOf({ username: 'm', mod: true, badges: {} }, 'streamer') === perms.LEVELS.moderator);
  ok('vip', perms.levelOf({ username: 'v', badges: { vip: '1' } }, 'streamer') === perms.LEVELS.vip);
  ok('subscriber', perms.levelOf({ username: 's', subscriber: true, badges: {} }, 'streamer') === perms.LEVELS.subscriber);
  ok('everyone', perms.levelOf({ username: 'e', badges: {} }, 'streamer') === perms.LEVELS.everyone);

  console.log('\n[moderation]');
  moderation.setFilter('bannedWords.words', ['heckword']);
  ok('mod is immune to caps', moderation.check('AAAAAAAAAAAAAAAAAAAA', { username: 'mod1' }, perms.LEVELS.moderator) === null);
  ok('caps caught', !!moderation.check('AAAAAAAAAAAAAAAAAAAA', { username: 'caps1' }, 0));
  ok('unpermitted link caught', moderation.check('visit spammy-site.biz/win', { username: 'link1' }, 0)?.action === 'delete');
  ok('allowlisted link allowed', moderation.check('clip at youtube.com/abc', { username: 'link2' }, 0) === null);
  ok('banned word caught', moderation.check('you are a heckword lol', { username: 'word1' }, 0)?.action === 'timeout');
  ok('normal message allowed', moderation.check('hey chat how is everyone today', { username: 'norm1' }, 0) === null);
  ok('emote spam caught', !!moderation.check('x', { username: 'em1', emotes: { '1': Array(9).fill('0-0') } }, 0));

  console.log('\n[variables]');
  ok('user+args', await variables.resolve('$(user) said $(args)', ctx({ tags: { 'display-name': 'Alex' }, args: ['hi', 'there'] })) === 'Alex said hi there');
  ok('positional', await variables.resolve('$(1)-$(2)', ctx({ args: ['a', 'b'] })) === 'a-b');
  ok('touser fallback', await variables.resolve('$(touser)', ctx({ tags: { 'display-name': 'Alex' }, args: [] })) === 'Alex');
  const c1 = await variables.resolve('$(count)', ctx({ commandName: 'selftest_deaths' }));
  const c2 = await variables.resolve('$(count)', ctx({ commandName: 'selftest_deaths' }));
  ok('counter increments', Number(c2) === Number(c1) + 1);

  console.log('\n[commands]');
  const mod = { level: perms.LEVELS.moderator, tags: { username: 'mod1', 'display-name': 'Mod' } };
  ok('addcom rejects non-mod', (await commands.handle(ctx({ name: 'addcom', args: ['!hi', 'hello', '$(user)'], level: 0 }))) === undefined);
  ok('addcom works', /Added !hi/.test(await commands.handle(ctx({ name: 'addcom', args: ['!hi', 'hello', '$(user)'], ...mod }))));
  ok('custom command runs', (await commands.handle(ctx({ name: 'hi', tags: { 'display-name': 'Viewer' } }))) === 'hello Viewer');
  ok('commands list', /!hi/.test(await commands.handle(ctx({ name: 'commands' }))));
  ok('quote add', /Quote #\d+ added/.test(await commands.handle(ctx({ name: 'quote', args: ['add', 'first', 'quote'], ...mod }))));
  ok('quote read', /first quote/.test(await commands.handle(ctx({ name: 'quote', args: [] }))));
  ok('permit (mod)', /can post one link/.test(await commands.handle(ctx({ name: 'permit', args: ['@someone'], ...mod }))));
  ok('delcom works', /Deleted !hi/.test(await commands.handle(ctx({ name: 'delcom', args: ['!hi'], ...mod }))));

  console.log(`\nResult: ${pass} passed, ${fail} failed.\n`);
  process.exit(fail ? 1 : 0);
})();
