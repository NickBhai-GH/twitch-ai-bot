'use strict';

// Fire a REAL spoken alert at the overlay so you can verify Virtual Nick speaks +
// the alert bubble renders. Usage:
//   node test-alert.js                  → follow
//   node test-alert.js sub Zak
//   node test-alert.js cheer Aria 500
//   node test-alert.js raid BigStreamer 142
// Make sure the OBS overlay browser source is open/refreshed first.
require('dotenv').config();
const tts = require('./lib/tts');
const g = require('./lib/greetings');

const PORT = process.env.OVERLAY_PORT || 4747;
const kind = (process.argv[2] || 'follow').toLowerCase();
const user = process.argv[3] || 'TestViewer';
const n = process.argv[4]; // bits / viewers / months depending on kind
const vars = { user, bits: n, viewers: n, months: n, recipient: 'SomeFan', count: n || 5 };

(async () => {
  const text = g.renderVoice(kind, vars);
  if (!text) { console.error('unknown kind:', kind); process.exit(1); }
  console.log('speaking:', text);
  let audio = null;
  if (await tts.health()) { const v = await tts.speak(text); if (v) audio = '/tts/' + v.file; }
  else console.warn('TTS server down — sending silent alert (bubble only)');
  const r = await fetch(`http://127.0.0.1:${PORT}/emit`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ type: 'alert', kind, label: g.voiceLabel(kind), text, audio }),
  });
  console.log('overlay /emit:', r.status, '— check the OBS overlay now.');
})();
