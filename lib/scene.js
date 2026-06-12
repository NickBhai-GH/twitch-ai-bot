'use strict';

// Rolling per-channel "what's happening on stream right now" summary, AUTO-inferred
// from recent chat by the local 3B. The moderation judge uses it so it understands
// that edgy-sounding lines may just be REACTIONS to shared content (a comedy special,
// a movie, a game) rather than attacks on a real person.
//
// Caller gates this with ENABLE_DEFERRED_MOD. Refreshes at most once per SCENE_TTL.

const URL = (process.env.OLLAMA_URL || 'http://localhost:11434').replace(/\/$/, '');
const MODEL = process.env.SCENE_MODEL || process.env.OLLAMA_MODEL || 'llama3.2:3b';
const TTL = Number(process.env.SCENE_TTL || 60) * 1000;

const cache = new Map(); // channel -> { scene, at }

const SYS = [
  'From recent Twitch chat, infer in ONE short line what is currently happening on the stream and what the chat is reacting to.',
  'Focus on shared CONTENT: what the streamer seems to be watching, playing, or showing — a movie, a comedy/stand-up special, a game, a video, music, IRL, or just chatting — plus the current topic or mood.',
  'This is used so a moderation system can tell that edgy-sounding reactions may just be reactions to that content. Be neutral and purely descriptive; do not moralise.',
  'Output ONLY the one-line description (max ~25 words). If you genuinely cannot tell, output exactly: unclear',
].join('\n');

async function infer(lines) {
  const res = await fetch(URL + '/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: MODEL,
      stream: false,
      options: { temperature: 0.2, num_predict: 60 },
      messages: [{ role: 'system', content: SYS }, { role: 'user', content: 'Recent chat:\n' + lines.join('\n') }],
    }),
  });
  if (!res.ok) throw new Error('ollama HTTP ' + res.status);
  const d = await res.json();
  return ((d.message && d.message.content) || '').replace(/\s+/g, ' ').trim();
}

// Throttled refresh. Call freely (e.g. on each moderated message) with the channel's
// recent lines; it only actually hits the LLM once per TTL. Returns the current scene.
async function maybeUpdate(channel, lines) {
  const k = String(channel || '').toLowerCase();
  const c = cache.get(k);
  const now = Date.now();
  if (c && now - c.at < TTL) return c.scene;
  if (!lines || lines.length < 3) return c ? c.scene : '';
  cache.set(k, { scene: c ? c.scene : '', at: now }); // claim the slot so we don't stampede
  try {
    const s = await infer(lines);
    const scene = s && s.toLowerCase() !== 'unclear' ? s : '';
    cache.set(k, { scene, at: Date.now() });
    return scene;
  } catch (e) {
    return c ? c.scene : '';
  }
}

function get(channel) {
  const c = cache.get(String(channel || '').toLowerCase());
  return c ? c.scene : '';
}

module.exports = { maybeUpdate, get, infer };
