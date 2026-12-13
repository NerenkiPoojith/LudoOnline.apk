// Dice-odds tuning: compare game length for classic rules, the home-path rules with fair dice,
// and the home-path rules with weighted dice. Usage: node dicesim.js [games]
require('../app/src/main/assets/www/engine.js');
const L = globalThis.Ludo;
const GAMES = +process.argv[2] || 1500;

function play(np, mode) {
  const colors = { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] }[np];
  const g = L.create(colors.map((c, i) => ({ id: 'p' + i, name: 'P' + i, color: c, bot: true })));
  if (mode === 'classic') { g.out = g.out.map(() => [true, true, true, true]); g.kills = g.kills.map(() => 1); }
  let turns = 0, rolls = 0, firstOut = null, firstKill = 0;
  let lastTurn = -1;
  while (!g.over && rolls < 20000) {
    if (g.turn !== lastTurn) { turns++; lastTurn = g.turn; }
    const v = mode === 'weighted' ? L.pickFace(L.diceWeights(g), Math.random()) : 1 + Math.floor(Math.random() * 6);
    rolls++;
    L.roll(g, v);
    if (g.rolled) {
      const c = L.choose(g);
      const ev = L.move(g, c.tok, c.home);
      if (ev.captured.length && !firstKill) firstKill = rolls;
    }
    if (firstOut === null && g.tokens.some((t) => t.every((p) => p !== -1))) firstOut = rolls;
  }
  return { rolls, stuck: !g.over };
}

function stats(arr) {
  const s = arr.slice().sort((a, b) => a - b);
  return { avg: Math.round(s.reduce((a, b) => a + b, 0) / s.length), med: s[s.length >> 1], p90: s[Math.floor(s.length * 0.9)], max: s[s.length - 1] };
}

for (const np of [2, 4]) {
  const row = {};
  for (const mode of ['classic', 'fair', 'weighted']) {
    const r = [];
    let stuck = 0;
    for (let i = 0; i < GAMES; i++) { const x = play(np, mode); r.push(x.rolls); if (x.stuck) stuck++; }
    row[mode] = Object.assign(stats(r), { stuck });
  }
  console.log(np + ' players — rolls per game (all players together):');
  for (const m in row) console.log('  ' + m.padEnd(9), JSON.stringify(row[m]), m !== 'classic' ? '(' + (row[m].avg / row.classic.avg * 100).toFixed(0) + '% of classic)' : '');
}
console.log('ODDS', JSON.stringify(L.ODDS));
