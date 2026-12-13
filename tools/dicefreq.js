// How often each face comes up in practice with given odds, plus game length (2 players).
require('../app/src/main/assets/www/engine.js');
const L = globalThis.Ludo;
const odds = JSON.parse(process.argv[2] || '{}');
Object.assign(L.ODDS, odds);
for (const np of [2, 4]) {
  const faces = [0, 0, 0, 0, 0, 0]; let total = 0, games = 0, rollsAll = 0;
  for (let n = 0; n < 1000; n++) {
    const colors = { 2: [0, 2], 4: [0, 1, 2, 3] }[np];
    const g = L.create(colors.map((c, i) => ({ id: 'p' + i, name: 'P' + i, color: c, bot: true })));
    let rolls = 0;
    while (!g.over && rolls < 20000) {
      const v = L.pickFace(L.diceWeights(g), Math.random());
      faces[v - 1]++; total++; rolls++;
      L.roll(g, v);
      if (g.rolled) { const c = L.choose(g); L.move(g, c.tok, c.home); }
    }
    games++; rollsAll += rolls;
  }
  console.log(np + 'p', JSON.stringify(L.ODDS), 'avg rolls', Math.round(rollsAll / games), 'faces %', faces.map((f) => (f / total * 100).toFixed(1)).join(' '));
}
