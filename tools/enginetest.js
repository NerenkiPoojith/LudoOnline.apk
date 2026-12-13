// Rules test: geometry checks + thousands of random computer games with invariant checks.
require('../app/src/main/assets/www/engine.js');
const L = globalThis.Ludo;
const assert = (c, m) => { if (!c) throw new Error(m); };

// geometry
const keys = new Set(L.TRACK.map((c) => c.join(',')));
assert(L.TRACK.length === 52 && keys.size === 52, 'track has 52 unique squares');
for (let i = 0; i < 52; i++) {
  const a = L.TRACK[i], b = L.TRACK[(i + 1) % 52];
  const dx = Math.abs(a[0] - b[0]), dy = Math.abs(a[1] - b[1]);
  assert(dx + dy === 1 || (dx === 1 && dy === 1), 'track squares adjacent at ' + i);
}
for (let c = 0; c < 4; c++) {
  const last = L.TRACK[L.abs(c, L.ENTRY)], h0 = L.HOME[c][0];
  assert(Math.abs(last[0] - h0[0]) + Math.abs(last[1] - h0[1]) === 1, 'home path starts next to the entrance ' + c);
  L.HOME[c].forEach((h) => assert(!keys.has(h.join(',')), 'home path is off the track'));
  // lap-around square sits right behind the start square
  const behind = L.TRACK[L.abs(c, L.BEHIND)], start = L.TRACK[L.START[c]];
  assert(Math.abs(behind[0] - start[0]) + Math.abs(behind[1] - start[1]) === 1, 'behind-start adjacent ' + c);
}
// path rules
assert(JSON.stringify(L.pathOf(48, 4, false)) === '[49,50,51,0]', 'closed home path: token laps round');
assert(JSON.stringify(L.pathOf(48, 4, true)) === '[49,50,52,53]', 'open home path: token turns in');
assert(JSON.stringify(L.pathOf(51, 3, true)) === '[0,1,2]', 'lapped token carries on');
assert(L.pathOf(55, 3, true) === null && JSON.stringify(L.pathOf(55, 2, true)) === '[56,57]', 'exact roll to finish');
assert(L.pathOf(-1, 5, true) === null && JSON.stringify(L.pathOf(-1, 6, false)) === '[0]', 'six to leave the yard');

// lock: needs all 4 out AND a capture; then the player chooses at the entrance
function twoPlayer() { return L.create([{ id: 'a', name: 'A', color: 0 }, { id: 'b', name: 'B', color: 2 }]); }
{
  const g = twoPlayer();
  g.tokens[0] = [48, -1, -1, -1]; g.out[0] = [true, true, true, true]; g.kills[0] = 0; g.dice = 4; g.rolled = true;
  assert(!L.unlocked(g, 0), 'all out but no capture: still locked');
  const o = L.options(g, 0);
  assert(o.length === 1 && o[0].path.join() === '49,50,51,0', 'locked: only the lap option');
  g.kills[0] = 1;
  assert(L.unlocked(g, 0), 'all out + capture: open');
  const o2 = L.options(g, 0);
  assert(o2.length === 2 && o2[0].home && o2[0].path.join() === '49,50,52,53' && !o2[1].home && o2[1].path.join() === '49,50,51,0', 'open: enter or go round');
  assert(!L.singleChoice(g), 'a real choice is never auto-played');
  const ev = L.move(g, 0, false);
  assert(ev.to === 0 && ev.lapped && !ev.forced, 'player chose to go round');
  g.tokens[0] = [10, 20, 30, 40]; g.dice = 3; g.rolled = true; g.turn = 0;
  assert(L.options(g, 0).length === 1, 'no choice away from the entrance');
}
{
  // capturing opens the path when all 4 have been out
  const g = twoPlayer();
  g.tokens[0] = [5, -1, -1, -1]; g.out[0] = [true, true, true, true];
  g.tokens[1] = [L.abs(0, 8) - 26 + 52 * 0, -1, -1, -1];   // yellow token 3 squares ahead of red's token
  g.tokens[1][0] = (L.abs(0, 9) - L.START[2] + 52) % 52;      // on red's relative square 9 (not safe)
  g.dice = 4; g.rolled = true;
  const ev = L.move(g, 0);
  assert(ev.captured.length === 1 && ev.opened && L.unlocked(g, 0), 'first capture opens the home path');
}
{
  // dice odds
  const g = twoPlayer();
  let w = L.diceWeights(g);
  assert(w[5] === 1 + L.ODDS.sixAllInYard && w.slice(0, 5).every((x) => x === 1), 'all in yard: 6 boosted only');
  g.tokens[0] = [5, -1, -1, -1]; g.out[0] = [true, false, false, false];
  g.tokens[1][0] = (L.abs(0, 9) - L.START[2] + 52) % 52;
  w = L.diceWeights(g);
  assert(w[3] === 1 + L.ODDS.capture && w[5] === 1 + L.ODDS.sixNeedOut, 'capture face and 6 boosted');
  g.kills[0] = 1; g.out[0] = [true, true, true, true];
  w = L.diceWeights(g);
  assert(w[3] === 1 && w[5] === 1 + L.ODDS.sixRefill, 'after a capture: no capture boost');
  g.sixes = 2;
  assert(L.diceWeights(g)[5] === 1, 'no 6 boost when a third 6 would lose the turn');
  const counts = [0, 0, 0, 0, 0, 0];
  for (let i = 0; i < 60000; i++) counts[L.pickFace([1, 1, 1, 1, 1, 2], Math.random()) - 1]++;
  assert(Math.abs(counts[5] / 60000 - 2 / 7) < 0.01 && Math.abs(counts[0] / 60000 - 1 / 7) < 0.01, 'pickFace follows the weights');
}

const stats = { games: 0, moves: 0, captures: 0, laps: 0, forcedLaps: 0, choseRound: 0, opened: 0, three6: 0, nomove: 0, maxRolls: 0 };
for (let n = 0; n < 3000; n++) {
  const np = 2 + (n % 3), colors = { 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] }[np];
  const g = L.create(colors.map((c, i) => ({ id: 'p' + i, name: 'P' + i, color: c, bot: true })));
  const weighted = n % 2 === 0;
  let rolls = 0, lastEv = 0;
  if (n % 7 === 0 && np > 2) { L.leave(g, 1); lastEv = g.ev.id; }
  while (!g.over) {
    assert(++rolls < 8000, 'game too long');
    const ev = L.roll(g, weighted ? L.pickFace(L.diceWeights(g), Math.random()) : 1 + Math.floor(Math.random() * 6));
    assert(ev && ev.id === lastEv + 1, 'roll event id'); lastEv = ev.id;
    if (ev.result === 'three6') stats.three6++;
    if (ev.result === 'nomove') stats.nomove++;
    if (g.rolled) {
      const seat = g.turn, wasOpen = L.unlocked(g, seat);
      const t = L.choose(g);
      assert(L.movable(g).includes(t.tok), 'computer picks a legal token');
      // humans may pick either option: sometimes take the other one
      const opts = L.options(g, t.tok);
      const home = opts.length > 1 && Math.random() < 0.3 ? !t.home : t.home;
      const mv = L.move(g, t.tok, home);
      assert(mv && mv.id === lastEv + 1, 'move event id'); lastEv = mv.id;
      assert(mv.path[mv.path.length - 1] === mv.to, 'path ends where the token lands');
      if (!wasOpen) assert(mv.path.every((p) => p < L.FIRST_HOME), 'no token enters a closed home path');
      if (opts.length > 1) assert(mv.to >= L.FIRST_HOME ? home : !home, 'the chosen option is the one played');
      stats.moves++; stats.captures += mv.captured.length;
      if (mv.lapped) stats.laps++;
      if (mv.forced) stats.forcedLaps++;
      if (mv.lapped && !mv.forced) stats.choseRound++;
      if (mv.opened) stats.opened++;
    }
    g.tokens.forEach((ts, s) => ts.forEach((p) => {
      assert(p >= -1 && p <= L.FINISH, 'position range');
      if (p >= L.FIRST_HOME) assert(L.unlocked(g, s), 'only unlocked players have tokens in the home path');
    }));
    const occ = {};
    g.tokens.forEach((ts, s) => ts.forEach((p) => {
      if (!L.onMain(p)) return;
      const a = L.abs(g.players[s].color, p);
      if (L.isSafe(a)) return;
      if (occ[a] !== undefined) assert(occ[a] === s, 'two colours share an unsafe square');
      occ[a] = s;
    }));
  }
  assert(new Set(g.ranks).size === g.players.length, 'every player ranked');
  stats.games++; stats.maxRolls = Math.max(stats.maxRolls, rolls);
}
assert(stats.forcedLaps > 0 && stats.choseRound > 0, 'forced laps and chosen laps both happened');
console.log('OK', stats);
