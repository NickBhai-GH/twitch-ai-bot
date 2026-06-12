'use strict';

// Standalone overlay SERVICE: serves the overlay/queue/player pages, a WebSocket bus
// for OBS + clients, owns the song queue, and exposes an /emit endpoint the bot POSTs
// events to. Run via overlay-server.js as its own systemd service so the overlay,
// queue and jukebox survive bot restarts/crashes. (The bot talks to it via overlay-client.js.)

const http = require('http');
const fs = require('fs');
const path = require('path');
const { WebSocketServer } = require('ws');
const songqueue = require('./songqueue');

const PUBLIC = path.join(__dirname, '..', 'public');
const MIME = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.wav': 'audio/wav', '.png': 'image/png', '.json': 'application/json' };

const clients = new Set();
let server = null;
let wss = null;

function readJson(req) {
  return new Promise((resolve) => {
    let b = '';
    req.on('data', (d) => { b += d; if (b.length > 1e6) req.destroy(); });
    req.on('end', () => { try { resolve(JSON.parse(b || '{}')); } catch { resolve({}); } });
    req.on('error', () => resolve({}));
  });
}

function broadcast(obj) {
  const msg = JSON.stringify(obj);
  for (const ws of clients) { try { ws.send(msg); } catch {} }
}

function start(port) {
  server = http.createServer(async (req, res) => {
    let p = decodeURIComponent((req.url || '/').split('?')[0]);
    // Allow the YouTube Music jukebox extension (content script) to call the queue endpoints.
    res.setHeader('Access-Control-Allow-Origin', 'https://music.youtube.com');
    res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
    if (req.method === 'OPTIONS') { res.writeHead(204); return res.end(); }
    if (p === '/status') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, clients: clients.size })); }
    // bot pushes overlay events (ai/toast/nowplaying/control) here
    if (p === '/emit' && req.method === 'POST') { const ev = await readJson(req); if (ev && ev.type) broadcast(ev); res.writeHead(200); return res.end('ok'); }
    if (p === '/test') {
      broadcast({ type: 'ai', user: 'test_viewer', question: 'is the overlay working?', answer: 'Yep, overlay and voice pipeline are live. Lets go chat' });
      broadcast({ type: 'toast', label: 'TEST', text: 'overlay toast working' });
      res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, clients: clients.size }));
    }
    // --- song queue ---
    if (p === '/queue/list') { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify(songqueue.publicList())); }
    if (p === '/queue/add' && req.method === 'POST') {
      const b = await readJson(req);
      try { const r = await songqueue.add(b.query, b.by, b.byDisplay); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: true, title: r.item.title, duration: r.item.duration, pos: r.pos })); }
      catch (e) { res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: false, error: e.message })); }
    }
    if (p === '/queue/next' && req.method === 'POST') { songqueue.next(); res.writeHead(200); return res.end('ok'); }
    if (p === '/queue/clear' && req.method === 'POST') { songqueue.clear(); res.writeHead(200); return res.end('ok'); }
    if (p === '/queue/wrongsong' && req.method === 'POST') { const b = await readJson(req); const t = songqueue.removeLastByUser(b.by); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: !!t, title: t ? t.title : null })); }
    if (p === '/queue/remove' && req.method === 'POST') { const t = songqueue.removeAt(parseInt(new URL(req.url, 'http://x').searchParams.get('pos'), 10)); res.writeHead(200, { 'Content-Type': 'application/json' }); return res.end(JSON.stringify({ ok: !!t, title: t ? t.title : null })); }
    if (p === '/queue/skip' && req.method === 'POST') { broadcast({ type: 'control', action: 'skip' }); res.writeHead(200); return res.end('ok'); }
    if (p === '/queue') p = '/queue.html';
    if (p === '/player') p = '/player.html';
    if (p === '/' || p === '/overlay') p = '/overlay.html';
    const fp = path.join(PUBLIC, path.normalize(p));
    if (!fp.startsWith(PUBLIC)) { res.writeHead(403); return res.end(); }
    fs.readFile(fp, (err, data) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, { 'Content-Type': MIME[path.extname(fp)] || 'application/octet-stream' });
      res.end(data);
    });
  });
  wss = new WebSocketServer({ server });
  wss.on('connection', (ws) => {
    clients.add(ws);
    try { ws.send(JSON.stringify({ type: 'queue', items: songqueue.publicList() })); } catch {}
    console.log(`[overlay] client connected (${clients.size} total)`);
    ws.on('close', () => { clients.delete(ws); console.log(`[overlay] client left (${clients.size} total)`); });
    ws.on('error', () => clients.delete(ws));
  });
  songqueue.setListener((items) => broadcast({ type: 'queue', items }));
  server.listen(port, '127.0.0.1', () => console.log(`[overlay] serving on http://127.0.0.1:${port}`));
}

module.exports = { start, broadcast };
