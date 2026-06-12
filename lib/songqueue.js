'use strict';

// Manual song-request queue. Resolves requests via yt-dlp (no API key), stores a
// FIFO queue, and notifies a listener (the overlay) on every change. the broadcaster plays
// songs manually from the control page (/queue); viewers add with !sr.

const { execFile } = require('child_process');
const store = require('./store');

const YTDLP = process.env.YTDLP_PATH || '/home/linuxbrew/.linuxbrew/bin/yt-dlp';
const MAX_QUEUE = 50;
const MAX_PER_USER = 2;
const MAX_DURATION = 12 * 60; // reject songs longer than 12 min

let queue = store.load('queue', []); // [{id,title,duration,url,channel,by,byDisplay,at}]
let listener = null;

function emit() { if (listener) listener(publicList()); }
function setListener(fn) { listener = fn; emit(); }
function save() { store.save('queue', queue); emit(); }

function publicList() {
  return queue.map((q, i) => ({ pos: i + 1, title: q.title, duration: q.duration, by: q.byDisplay || q.by, url: q.url, id: q.id }));
}
function list() { return queue.slice(); }
function count() { return queue.length; }
function fmtDur(s) { s = Math.floor(s || 0); return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0'); }

// Resolve a query (song name OR YouTube URL) to {id,title,duration,channel,url}.
function resolve(query) {
  const q = String(query).trim();
  const isUrl = /^https?:\/\//i.test(q);
  const target = isUrl ? q : 'ytsearch1:' + q;
  const fmt = '%(id)s\t%(title)s\t%(duration)s\t%(channel)s';
  const args = isUrl
    ? ['--no-warnings', '--no-playlist', '--print', fmt, target]
    : ['--no-warnings', '--flat-playlist', '--print', fmt, target];
  return new Promise((res, rej) => {
    execFile(YTDLP, args, { timeout: 22000 }, (err, stdout) => {
      if (err) return rej(new Error("couldn't find that song"));
      const [id, title, duration, channel] = (stdout.trim().split('\n')[0] || '').split('\t');
      if (!id || !title) return rej(new Error('no result for that'));
      res({ id, title, duration: parseFloat(duration) || 0, channel: channel || '', url: 'https://www.youtube.com/watch?v=' + id });
    });
  });
}

async function add(query, by, byDisplay) {
  if (queue.length >= MAX_QUEUE) throw new Error('the queue is full right now');
  if (queue.filter((q) => q.by === by).length >= MAX_PER_USER) throw new Error(`you already have ${MAX_PER_USER} songs queued`);
  const r = await resolve(query);
  if (r.duration && r.duration > MAX_DURATION) throw new Error('that song is too long (12 min max)');
  if (queue.some((q) => q.id === r.id)) throw new Error('that song is already in the queue');
  queue.push({ ...r, by, byDisplay, at: Date.now() });
  save();
  return { item: queue[queue.length - 1], pos: queue.length };
}

function next() { const t = queue.shift(); save(); return t || null; }
function removeAt(n) { if (n < 1 || n > queue.length) return null; const [t] = queue.splice(n - 1, 1); save(); return t; }
function removeLastByUser(by) {
  for (let i = queue.length - 1; i >= 0; i--) if (queue[i].by === by) { const [t] = queue.splice(i, 1); save(); return t; }
  return null;
}
function clear() { const n = queue.length; queue = []; save(); return n; }

module.exports = { resolve, add, next, removeAt, removeLastByUser, clear, list, count, publicList, setListener, fmtDur, MAX_PER_USER };
