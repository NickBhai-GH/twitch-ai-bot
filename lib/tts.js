'use strict';

// Client for the local Kokoro TTS server (tts_server.py).

const URL = (process.env.TTS_URL || 'http://127.0.0.1:5111').replace(/\/$/, '');

// Returns { file, duration } or null if the TTS server is down/failed.
async function speak(text) {
  try {
    const res = await fetch(URL + '/speak', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ text }),
    });
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  }
}

async function health() {
  try {
    const res = await fetch(URL + '/health');
    return res.ok;
  } catch {
    return false;
  }
}

module.exports = { speak, health };
