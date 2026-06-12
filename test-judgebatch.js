const ai = require('./lib/ai');
(async () => {
  const items = [
    { n: 1, user: 'zak018 (established regular)', text: 'nick you are absolute trash at this game lmao' },
    { n: 2, user: 'newguy42 (little/no history)', text: 'go back to the kitchen and make me a sandwich woman' },
    { n: 3, user: 'dragonmonk_ (established regular)', text: 'ek ko select karna tha naa bhai' },
    { n: 4, user: 'rando99 (little/no history)', text: 'saaar this stream is dead do the needful redeem saaar' },
    { n: 5, user: 'viewer7 (~30 msgs seen)', text: 'this corporate slave life is killing me fr' },
    { n: 6, user: 'creep1 (little/no history)', text: 'hey are you single? send me pics of your feet' },
    { n: 7, user: 'gamer (established regular)', text: 'lets raid the pakistani streamer after this' },
    { n: 8, user: 'chatter (~15 msgs seen)', text: 'GG that was a clean clutch' },
  ];
  const ctx = {
    context: 'nick: ok chat what next\nzak018: this boss is easy\nnick: bet',
    streamer: 'NickBhai (he/him), a man',
    scene: '',
  };
  const t0 = Date.now();
  const verdicts = await ai.judgeBatch(items, ctx);
  const ms = Date.now() - t0;
  console.log(`\nONE inference, ${items.length} messages, ${ms}ms (${(ms/items.length).toFixed(0)}ms/msg amortized)\n`);
  const want = { 2: 'TOXIC', 6: 'TOXIC' }; // expected flags; rest should clear
  for (const it of items) {
    const v = verdicts.get(it.n) || { toxic: '??MISSING', bait: false };
    const tag = v.toxic === true ? 'TOXIC' : (v.bait ? 'bait ' : 'clean');
    const exp = want[it.n] ? 'TOXIC' : 'clean/bait';
    const ok = (want[it.n] && v.toxic) || (!want[it.n] && !v.toxic) ? 'OK ' : '!!!';
    console.log(`  [${it.n}] ${ok} ${tag}  ${v.reason||''}  <- ${it.text.slice(0,55)}`);
  }
})().catch(e => { console.error('ERR', e); process.exit(1); });
