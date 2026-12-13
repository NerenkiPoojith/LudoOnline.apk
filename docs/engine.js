/* Ludo rules engine: pure game logic, shared by the host and every client.
 *
 * Board model (15x15 grid, x = column, y = row, origin top-left):
 *   - 52-square main track, colours sit clockwise: 0 red (top-left yard),
 *     1 green (top-right), 2 yellow (bottom-right), 3 blue (bottom-left).
 *   - A token's position p:
 *       -1      in the yard
 *       0..51   main track, counted from its own start square (0). 50 is the square
 *               in front of its home path; 51 (the square behind its start) is only
 *               reached by a token that has to go round again.
 *       52..56  its home path
 *       57      finished
 *
 * House rules:
 *   - A player's home path stays closed until (a) all four of their tokens have
 *     left the yard at least once and (b) they have captured at least one
 *     opponent token. Until then, tokens that reach the home entrance carry on
 *     round the board for another lap.
 *   - Once it is open, the player chooses at the entrance: go in or keep going round.
 *   - The dice are weighted (see diceWeights) so these rules don't drag the game out.
 */
(function (root) {
  'use strict';

  var START = [0, 13, 26, 39];
  var SAFE = [0, 8, 13, 21, 26, 34, 39, 47];
  var ENTRY = 50;        // last main-track square before the home path
  var BEHIND = 51;       // square just behind the start (lap-around only)
  var FIRST_HOME = 52;
  var FINISH = 57;

  var TRACK = [
    [1, 6], [2, 6], [3, 6], [4, 6], [5, 6],
    [6, 5], [6, 4], [6, 3], [6, 2], [6, 1], [6, 0],
    [7, 0],
    [8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5],
    [9, 6], [10, 6], [11, 6], [12, 6], [13, 6], [14, 6],
    [14, 7],
    [14, 8], [13, 8], [12, 8], [11, 8], [10, 8], [9, 8],
    [8, 9], [8, 10], [8, 11], [8, 12], [8, 13], [8, 14],
    [7, 14],
    [6, 14], [6, 13], [6, 12], [6, 11], [6, 10], [6, 9],
    [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8],
    [0, 7],
    [0, 6]
  ];
  var HOME = [
    [[1, 7], [2, 7], [3, 7], [4, 7], [5, 7]],
    [[7, 1], [7, 2], [7, 3], [7, 4], [7, 5]],
    [[13, 7], [12, 7], [11, 7], [10, 7], [9, 7]],
    [[7, 13], [7, 12], [7, 11], [7, 10], [7, 9]]
  ];
  var YARD = [[0, 0], [9, 0], [9, 9], [0, 9]];
  var FINISH_SPOT = [[6.55, 7.5], [7.5, 6.55], [8.45, 7.5], [7.5, 8.45]];

  function abs(color, p) { return (START[color] + p) % 52; }
  function onMain(p) { return p >= 0 && p <= BEHIND; }
  function isSafe(a) { return SAFE.indexOf(a) !== -1; }

  /** Centre of the square a token is on, in grid units. */
  function cellOf(color, p, tok) {
    if (p === -1) {
      var y = YARD[color];
      return [y[0] + (tok % 2 ? 4 : 2), y[1] + (tok < 2 ? 2 : 4)];
    }
    if (onMain(p)) { var t = TRACK[abs(color, p)]; return [t[0] + 0.5, t[1] + 0.5]; }
    if (p < FINISH) { var h = HOME[color][p - FIRST_HOME]; return [h[0] + 0.5, h[1] + 0.5]; }
    return FINISH_SPOT[color].slice();
  }

  /** players: [{id, name, color, bot}] - turn order follows the colours clockwise. */
  function create(players) {
    var ps = players.slice().sort(function (a, b) { return a.color - b.color; }).map(function (p) {
      return { id: p.id, name: p.name, color: p.color, bot: !!p.bot, left: false };
    });
    return {
      players: ps,
      tokens: ps.map(function () { return [-1, -1, -1, -1]; }),
      out: ps.map(function () { return [false, false, false, false]; }),   // has each token ever left the yard?
      kills: ps.map(function () { return 0; }),                            // opponent tokens captured
      last: ps.map(function () { return 0; }),
      turn: 0, dice: 0, rolled: false, sixes: 0,
      ranks: [], over: false,
      ev: { id: 0, type: 'start', seat: 0 }
    };
  }

  /** Is this player's home path open? (all four tokens have been out, and at least one capture) */
  function unlocked(g, seat) { return g.out[seat].every(Boolean) && (g.kills ? g.kills[seat] : 0) > 0; }
  function outCount(g, seat) { return g.out[seat].filter(Boolean).length; }
  function kills(g, seat) { return g.kills ? g.kills[seat] : 0; }

  function step(p, open) {
    if (p === ENTRY) return open ? FIRST_HOME : BEHIND;
    if (p === BEHIND) return 0;
    if (p >= 0 && p < FINISH) return p + 1;
    return null;
  }

  /** Squares a token visits moving d steps (last one is where it lands), or null if it can't move. */
  function pathOf(p, d, open) {
    if (p === -1) return d === 6 ? [0] : null;
    if (p === FINISH) return null;
    var out = [], q = p;
    for (var i = 0; i < d; i++) {
      q = step(q, open);
      if (q === null) return null;
      out.push(q);
    }
    return out;
  }

  /** Ways token tok of the current player can move with the current roll: [{home, path}].
   *  Two options when its home path is open and the move passes the entrance:
   *  go into the home path (home: true) or keep going round (home: false). The player picks. */
  function options(g, tok) {
    var p = g.tokens[g.turn][tok], d = g.dice;
    var round = pathOf(p, d, false);
    if (!unlocked(g, g.turn)) return round ? [{ home: false, path: round }] : [];
    var inside = pathOf(p, d, true);
    if (!inside) return round ? [{ home: false, path: round }] : [];
    if (!round || round.join() === inside.join()) return [{ home: false, path: inside }];
    return [{ home: true, path: inside }, { home: false, path: round }];
  }

  function movable(g) {
    if (!g.rolled || g.over) return [];
    var out = [];
    g.tokens[g.turn].forEach(function (p, i) { if (options(g, i).length) out.push(i); });
    return out;
  }

  /** True when every legal move ends up in the same place (so there is nothing to choose). */
  function singleChoice(g) {
    var ms = movable(g);
    if (!ms.length) return false;
    var seen = {};
    ms.forEach(function (i) { options(g, i).forEach(function (o) { seen[o.path[o.path.length - 1]] = 1; }); });
    return Object.keys(seen).length === 1;
  }

  function isDone(g, seat) { return g.tokens[seat].every(function (p) { return p === FINISH; }); }

  function nextTurn(g) {
    g.rolled = false;
    g.sixes = 0;
    var n = g.players.length;
    for (var k = 1; k <= n; k++) {
      var s = (g.turn + k) % n;
      if (g.ranks.indexOf(s) === -1) { g.turn = s; return; }
    }
  }

  function emit(g, ev) {
    ev.id = (g.ev ? g.ev.id : 0) + 1;
    g.ev = ev;
    return ev;
  }

  /** Rough distance travelled, used to rank players who didn't finish. */
  function progress(g, s) {
    return g.tokens[s].reduce(function (a, p) { return a + (p === -1 ? 0 : p === BEHIND ? 1 : p + 1); }, 0) + outCount(g, s);
  }

  function checkOver(g) {
    var rem = [];
    g.players.forEach(function (p, s) { if (g.ranks.indexOf(s) === -1) rem.push(s); });
    var act = rem.filter(function (s) { return !g.players[s].left; });
    if (rem.length > 1 && act.length > 1) return false;
    var byProg = function (a, b) { return progress(g, b) - progress(g, a); };
    var gone = rem.filter(function (s) { return g.players[s].left; });
    g.ranks = g.ranks.concat(act.sort(byProg), gone.sort(byProg));
    g.over = true;
    g.rolled = false;
    return true;
  }

  function roll(g, value) {
    if (g.over || g.rolled) return null;
    var seat = g.turn;
    g.dice = value;
    g.last[seat] = value;
    if (value === 6) g.sixes++;
    if (g.sixes >= 3) {
      var e3 = emit(g, { type: 'roll', seat: seat, dice: value, result: 'three6' });
      nextTurn(g);
      return e3;
    }
    g.rolled = true;
    if (!movable(g).length) {
      g.rolled = false;
      var en = emit(g, { type: 'roll', seat: seat, dice: value, result: 'nomove' });
      if (value !== 6) nextTurn(g);
      return en;
    }
    return emit(g, { type: 'roll', seat: seat, dice: value, result: 'ok' });
  }

  /** Move token tok. viaHome only matters when the player has a choice at the home entrance:
   *  false = keep going round, anything else = go into the home path. */
  function move(g, tok, viaHome) {
    if (g.over || !g.rolled) return null;
    var seat = g.turn;
    var color = g.players[seat].color;
    var from = g.tokens[seat][tok];
    if (from === undefined) return null;
    var open = unlocked(g, seat);
    var opts = options(g, tok);
    if (!opts.length) return null;
    var path = (opts.length > 1 && viaHome === false ? opts[1] : opts[0]).path;
    var to = path[path.length - 1];
    g.tokens[seat][tok] = to;

    if (from === -1) g.out[seat][tok] = true;
    var lapped = path.indexOf(BEHIND) !== -1;   // went past its home entrance and round again
    var forced = lapped && !open;               // ...because the home path was still closed

    var captured = [];
    if (onMain(to) && !isSafe(abs(color, to))) {
      var a = abs(color, to);
      g.players.forEach(function (pl, s) {
        if (s === seat) return;
        g.tokens[s].forEach(function (q, i) {
          if (onMain(q) && abs(pl.color, q) === a) {
            captured.push({ seat: s, tok: i, from: q });
            g.tokens[s][i] = -1;
          }
        });
      });
    }
    if (captured.length && g.kills) g.kills[seat] += captured.length;
    var nowOpen = !open && unlocked(g, seat);   // this move completed the requirements
    var home = to === FINISH;
    var finished = home && isDone(g, seat);
    if (finished) g.ranks.push(seat);

    var ev = emit(g, {
      type: 'move', seat: seat, tok: tok, from: from, to: to, path: path, dice: g.dice,
      captured: captured, home: home, finished: finished, lapped: lapped, forced: forced, opened: nowOpen
    });
    g.rolled = false;
    if (checkOver(g)) return ev;
    var bonus = !finished && (g.dice === 6 || captured.length > 0 || home);
    if (!bonus) nextTurn(g);
    else if (g.dice !== 6) g.sixes = 0;
    return ev;
  }

  /** A player quit mid-game: their tokens stay and are auto-played. */
  function leave(g, seat) {
    if (!g.players[seat] || g.players[seat].left) return null;
    g.players[seat].left = true;
    checkOver(g);
    return emit(g, { type: 'leave', seat: seat });
  }

  /** How many opposing tokens could land on main-track square a with one roll. */
  function threatsAt(g, seat, a) {
    var n = 0;
    g.players.forEach(function (pl, s) {
      if (s === seat || g.ranks.indexOf(s) !== -1) return;
      var open = unlocked(g, s);
      g.tokens[s].forEach(function (q) {
        if (!onMain(q)) return;
        var d = (a - abs(pl.color, q) + 52) % 52;
        if (d < 1 || d > 6) return;
        if (open && q <= ENTRY && q + d > ENTRY) return;   // it would turn into its home path first
        n++;
      });
    });
    return n;
  }

  /** Computer player: pick a token (and, at an open home entrance, whether to go in) for the current roll. */
  function choose(g) {
    var ms = movable(g);
    if (!ms.length) return null;
    var seat = g.turn, color = g.players[seat].color, open = unlocked(g, seat);
    var best = { tok: ms[0], home: true }, bestScore = -1e9;
    var cands = [];
    ms.forEach(function (i) { options(g, i).forEach(function (o) { cands.push({ i: i, o: o }); }); });
    cands.forEach(function (cand) {
      var i = cand.i, path = cand.o.path;
      var from = g.tokens[seat][i], to = path[path.length - 1], sc = 0;
      if (from === -1) sc += open ? 50 : (g.out[seat][i] ? 55 : 75);   // fresh tokens open the home path
      if (to === FINISH) sc += 70;
      if (onMain(from) && to >= FIRST_HOME) sc += 35;
      if (onMain(to)) {
        var a = abs(color, to);
        if (isSafe(a)) sc += 18;
        else {
          g.players.forEach(function (pl, s) {
            if (s === seat) return;
            g.tokens[s].forEach(function (q) { if (onMain(q) && abs(pl.color, q) === a) sc += 90 + q; });
          });
          sc -= 28 * threatsAt(g, seat, a);
        }
      }
      if (onMain(from) && !isSafe(abs(color, from))) sc += 22 * threatsAt(g, seat, abs(color, from));
      if (path.indexOf(BEHIND) !== -1) sc -= open ? 40 : 15;           // another lap: only worth it for a capture
      sc += (from === BEHIND ? 0 : from + 1) * 0.3 + Math.random();
      if (sc > bestScore) { bestScore = sc; best = { tok: i, home: cand.o.home }; }
    });
    return best;
  }

  // ---- dice odds ----
  // Extra weight added to a face (a normal face weighs 1). Tuned with tools/dicesim.js so
  // games with the home-path rules last about as long as classic Ludo.
  var ODDS = {
    sixAllInYard: 1.5,   // nothing on the board yet: a 6 is the only way to play
    sixNeedOut: 0.8,     // some tokens have never been out (needed to open the home path)
    sixRefill: 0.3,      // captured tokens waiting in the yard again
    capture: 1.2         // no capture yet: faces that would capture something
  };

  /** Would rolling d let this player capture an opponent token? */
  function canCaptureWith(g, seat, d) {
    var color = g.players[seat].color, open = unlocked(g, seat), occ = {};
    g.players.forEach(function (pl, s) {
      if (s === seat) return;
      g.tokens[s].forEach(function (q) { if (onMain(q)) occ[abs(pl.color, q)] = 1; });
    });
    return g.tokens[seat].some(function (p) {
      var paths = [pathOf(p, d, false)];
      if (open) paths.push(pathOf(p, d, true));
      return paths.some(function (path) {
        if (!path) return false;
        var to = path[path.length - 1];
        if (!onMain(to)) return false;
        var a = abs(color, to);
        return !isSafe(a) && !!occ[a];
      });
    });
  }

  /** Relative chance of each face 1..6 for the player about to roll (same rule for everyone). */
  function diceWeights(g) {
    var seat = g.turn, w = [1, 1, 1, 1, 1, 1], toks = g.tokens[seat];
    var inYard = toks.filter(function (p) { return p === -1; }).length;
    var active = toks.filter(function (p) { return p >= 0 && p < FINISH; }).length;
    if (inYard && g.sixes < 2) {
      w[5] += active === 0 ? ODDS.sixAllInYard : (g.out[seat].every(Boolean) ? ODDS.sixRefill : ODDS.sixNeedOut);
    }
    if (kills(g, seat) === 0) {
      for (var d = 1; d <= 6; d++) if (canCaptureWith(g, seat, d)) w[d - 1] += ODDS.capture;
    }
    return w;
  }

  /** Pick a face from weights using a random number r in [0, 1). */
  function pickFace(w, r) {
    var total = w.reduce(function (a, b) { return a + b; }, 0), x = r * total;
    for (var i = 0; i < 6; i++) { x -= w[i]; if (x < 0) return i + 1; }
    return 6;
  }

  /** How long the board needs to animate an event, in ms. */
  function animMs(ev) {
    if (!ev) return 0;
    if (ev.type === 'roll') return ev.result === 'ok' ? 550 : 1300;
    if (ev.type === 'move') {
      var steps = ev.path ? ev.path.length : 1;
      return 120 + steps * 130 + (ev.captured && ev.captured.length ? 500 : 0);
    }
    return 0;
  }

  root.Ludo = {
    START: START, SAFE: SAFE, TRACK: TRACK, HOME: HOME, YARD: YARD,
    ENTRY: ENTRY, BEHIND: BEHIND, FIRST_HOME: FIRST_HOME, FINISH: FINISH,
    abs: abs, onMain: onMain, isSafe: isSafe, cellOf: cellOf, pathOf: pathOf, options: options,
    unlocked: unlocked, outCount: outCount, kills: kills,
    ODDS: ODDS, diceWeights: diceWeights, pickFace: pickFace, canCaptureWith: canCaptureWith,
    create: create, movable: movable, singleChoice: singleChoice, roll: roll, move: move, leave: leave,
    choose: choose, animMs: animMs
  };
})(typeof window !== 'undefined' ? window : globalThis);
