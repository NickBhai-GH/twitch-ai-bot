'use strict';

// Scheduled/rotating chat messages. A timer fires only when BOTH its interval has
// elapsed AND at least `minMessages` chat lines have passed since it last fired,
// so timers never spam into an empty/slow chat.

const store = require('./store');
const variables = require('./variables');

let timers = [];
let chatCount = 0;
let sayFn = null;
let channelLogin = '';
let ticker = null;

function load() {
  timers = store.load('timers', []).map((t) => ({
    ...t,
    lastFiredAt: 0,
    lastFiredCount: 0,
  }));
}

function reload() {
  const prev = new Map(timers.map((t) => [t.name, t]));
  load();
  // preserve runtime fire state for timers that still exist
  for (const t of timers) {
    const old = prev.get(t.name);
    if (old) {
      t.lastFiredAt = old.lastFiredAt;
      t.lastFiredCount = old.lastFiredCount;
    }
  }
}

function onMessage() {
  chatCount += 1;
}

async function tick() {
  const now = Date.now();
  for (const t of timers) {
    if (t.enabled === false) continue;
    const dueTime = now - t.lastFiredAt >= t.intervalSec * 1000;
    const dueMsgs = chatCount - t.lastFiredCount >= (t.minMessages || 0);
    if (dueTime && dueMsgs) {
      t.lastFiredAt = now;
      t.lastFiredCount = chatCount;
      try {
        const text = await variables.resolve(t.message, { tags: {}, args: [], channelLogin });
        if (text && sayFn) sayFn(text);
      } catch (e) {
        console.error('[timer] ' + t.name + ' failed:', e.message);
      }
    }
  }
}

function start(say, channel) {
  sayFn = say;
  channelLogin = channel;
  load();
  if (ticker) clearInterval(ticker);
  ticker = setInterval(tick, 10000); // check every 10s
}

module.exports = { start, reload, onMessage };
