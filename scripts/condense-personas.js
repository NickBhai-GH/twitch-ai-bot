'use strict';

// Background persona condenser. Run once (default) from a systemd timer, or with
// --loop to self-schedule. Turns buffered raw chat lines into short persona notes
// via the local 3B model. Safe to run anytime; no-ops when nothing is due.
//   node scripts/condense-personas.js          # one pass
//   node scripts/condense-personas.js --loop    # continuous (PERSONA_CONDENSE_INTERVAL sec)

const { condenseOnce } = require('../lib/personas-condense');

(async () => {
  const loop = process.argv.includes('--loop');
  const intervalSec = Number(process.env.PERSONA_CONDENSE_INTERVAL || 300);
  do {
    try {
      const r = await condenseOnce(10);
      // Only log when work actually happened — the --loop pass runs every few minutes and is
      // almost always a no-op (due:0), which otherwise floods the journal with idle ticks.
      if (r.done > 0 || r.due > 0) console.log(new Date().toISOString(), 'condense', JSON.stringify(r));
    } catch (e) {
      console.error(new Date().toISOString(), 'condense error', e.message);
    }
    if (loop) await new Promise((res) => setTimeout(res, intervalSec * 1000));
  } while (loop);
})();
