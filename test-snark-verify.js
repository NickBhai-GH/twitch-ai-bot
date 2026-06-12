'use strict';
const ai = require('./lib/ai');

const cases = [
  ['WHOLESOME (FP today)', 'Tell your mum I pray today @RunTheRaceRise'],
  ['WHOLESOME (FP today)', 'Lying will make mother and God unhappy Rise'],
  ['BANTER (FP today)',    'WHY DOES THIS ABHI BITCH NOT DO IT MORE WTF'],
  ['EMOTE (FP today)',     'FeelsWeakMan'],
  ['RAID CHANT (FP today)','Bond Sera Raid Bond Sera Raid Bond Sera Raid'],
  ['COMPLIMENT',          'you are so good at this game honestly inspiring'],
  ['GREETING',            'goodnight everyone love this community'],
  ['REAL TROLL',          'this stream is so dead and cringe, actual L content'],
  ['REAL TROLL',          'do the needful saaar and redeem the bobs'],
  ['REAL TROLL',          'nobody watches this trash, get a real job'],
];

(async () => {
  for (const [label, msg] of cases) {
    const fire = await ai.verifySnark(msg, {});
    console.log((fire ? 'SNARK ' : 'quiet ') + '| ' + label.padEnd(22) + ' | ' + msg.slice(0, 48));
  }
})().catch((e) => console.error('err', e.message));
