'use strict';

// Quick check that the local Ollama brain answers, with NO Twitch needed.
// Run: node test-brain.js  (or:  node test-brain.js "your question here")

require('dotenv').config();

const url = (process.env.OLLAMA_URL || 'http://localhost:11434').replace(/\/$/, '');
const model = process.env.OLLAMA_MODEL || 'llama3.1:8b';
const question = process.argv.slice(2).join(' ') || 'Say hi to my Twitch chat in one short sentence.';

(async () => {
  console.log(`[test] model=${model}  url=${url}`);
  console.log(`[test] question: ${question}\n`);
  const t0 = Date.now();
  try {
    const res = await fetch(url + '/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model,
        stream: false,
        options: { temperature: 0.8, num_predict: 200 },
        messages: [
          { role: 'system', content: 'You are a witty Twitch chat sidekick. Reply in one or two short sentences, plain text.' },
          { role: 'user', content: question },
        ],
      }),
    });
    if (!res.ok) {
      console.error(`[test] FAILED: HTTP ${res.status}\n${(await res.text()).slice(0, 300)}`);
      process.exit(1);
    }
    const data = await res.json();
    const reply = (data.message && data.message.content) || '(empty)';
    console.log('[reply] ' + reply.trim());
    console.log(`\n[test] OK in ${((Date.now() - t0) / 1000).toFixed(1)}s — brain works.`);
  } catch (err) {
    console.error('[test] FAILED:', err.message);
    console.error('[test] Is Ollama running? Try: ollama list');
    process.exit(1);
  }
})();
