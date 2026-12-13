/* Canvas board: draws the board and tokens, animates moves, handles taps. */
(function (root) {
  'use strict';
  var L = root.Ludo;

  var COLORS = [
    { main: '#ef4b4b', dark: '#a51f1f', light: '#ffd2d2', name: 'Red' },
    { main: '#22b573', dark: '#11774a', light: '#c6f0da', name: 'Green' },
    { main: '#ffc542', dark: '#b8860b', light: '#fff0c9', name: 'Yellow' },
    { main: '#3f8cff', dark: '#1d58b8', light: '#cfe1ff', name: 'Blue' }
  ];
  var STEP_MS = 130;

  function Board(canvas) {
    this.cv = canvas;
    this.ctx = canvas.getContext('2d');
    this.rot = 0;            // number of 90deg counter-clockwise turns (puts "my" colour bottom-left)
    this.game = null;
    this.anim = null;
    this.lastEvId = null;
    this.highlight = [];     // token indices of the current seat that can be tapped
    this.drawn = [];
    this.onTap = null;
    this.px = 300;
    var self = this;
    canvas.addEventListener('pointerdown', function (e) { self._tap(e); });
  }

  Board.COLORS = COLORS;

  Board.prototype.resize = function (px) {
    var dpr = Math.min(root.devicePixelRatio || 1, 3);
    this.px = px;
    this.dpr = dpr;
    this.cv.style.width = px + 'px';
    this.cv.style.height = px + 'px';
    this.cv.width = Math.round(px * dpr);
    this.cv.height = Math.round(px * dpr);
  };

  Board.prototype.setGame = function (g) {
    var ev = g && g.ev;
    if (this.lastEvId !== null && ev && ev.id > this.lastEvId && ev.type === 'move') {
      this.anim = { ev: ev, t0: performance.now() };
    } else if (!ev || this.lastEvId === null || ev.id < this.lastEvId) {
      this.anim = null;
    }
    this.lastEvId = ev ? ev.id : null;
    this.game = g;
  };

  Board.prototype.reset = function () { this.game = null; this.anim = null; this.lastEvId = null; this.highlight = []; };

  // ---- coordinates ----
  function rotCCW(x, y, k) { for (var i = 0; i < k; i++) { var t = x; x = y; y = 15 - t; } return [x, y]; }
  function rotCW(x, y, k) { for (var i = 0; i < k; i++) { var t = x; x = 15 - y; y = t; } return [x, y]; }

  Board.prototype.viewCorner = function (color) { return (color - this.rot + 4) % 4; }; // 0 TL, 1 TR, 2 BR, 3 BL

  // ---- drawing helpers ----
  function circle(c, x, y, r) { c.beginPath(); c.arc(x, y, r, 0, Math.PI * 2); }
  function roundRect(c, x, y, w, h, r) {
    c.beginPath();
    c.moveTo(x + r, y); c.lineTo(x + w - r, y); c.quadraticCurveTo(x + w, y, x + w, y + r);
    c.lineTo(x + w, y + h - r); c.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    c.lineTo(x + r, y + h); c.quadraticCurveTo(x, y + h, x, y + h - r);
    c.lineTo(x, y + r); c.quadraticCurveTo(x, y, x + r, y);
    c.closePath();
  }
  function star(c, x, y, r) {
    c.beginPath();
    for (var i = 0; i < 10; i++) {
      var a = -Math.PI / 2 + i * Math.PI / 5, rr = i % 2 ? r * 0.45 : r;
      c.lineTo(x + Math.cos(a) * rr, y + Math.sin(a) * rr);
    }
    c.closePath();
  }

  Board.prototype._drawStatic = function (c, now) {
    var g = this.game;
    c.fillStyle = '#fdfbf6';
    c.fillRect(0, 0, 15, 15);

    // yards
    for (var k = 0; k < 4; k++) {
      var col = COLORS[k], o = L.YARD[k];
      c.fillStyle = col.main;
      c.fillRect(o[0], o[1], 6, 6);
      c.fillStyle = '#fff';
      roundRect(c, o[0] + 0.8, o[1] + 0.8, 4.4, 4.4, 0.75);
      c.fill();
      for (var t = 0; t < 4; t++) {
        var p = L.cellOf(k, -1, t);
        c.fillStyle = col.light;
        circle(c, p[0], p[1], 0.62); c.fill();
        c.strokeStyle = col.main; c.lineWidth = 0.08; c.stroke();
      }
    }

    // active yard glow
    if (g && !g.over) {
      var ac = g.players[g.turn].color, ao = L.YARD[ac];
      var pulse = 0.55 + 0.45 * Math.sin(now / 260);
      c.strokeStyle = 'rgba(255,255,255,' + (0.5 + 0.5 * pulse).toFixed(2) + ')';
      c.lineWidth = 0.16;
      c.strokeRect(ao[0] + 0.12, ao[1] + 0.12, 5.76, 5.76);
    }

    // main track
    c.lineWidth = 0.035;
    c.strokeStyle = '#cbc6de';
    L.TRACK.forEach(function (cell, i) {
      var startColor = L.START.indexOf(i);
      c.fillStyle = startColor >= 0 ? COLORS[startColor].main : '#fff';
      c.fillRect(cell[0], cell[1], 1, 1);
      c.strokeRect(cell[0], cell[1], 1, 1);
      if (L.SAFE.indexOf(i) >= 0 && startColor < 0) {
        star(c, cell[0] + 0.5, cell[1] + 0.5, 0.36);
        c.fillStyle = '#ece8f7'; c.fill();
        c.strokeStyle = '#8a83b5'; c.lineWidth = 0.045; c.stroke();
        c.lineWidth = 0.035; c.strokeStyle = '#cbc6de';
      } else if (startColor >= 0) {
        star(c, cell[0] + 0.5, cell[1] + 0.5, 0.3);
        c.fillStyle = 'rgba(255,255,255,0.55)'; c.fill();
      }
    });
    // home columns (dimmed with a padlock while that player's home path is still closed)
    var locked = [false, false, false, false], self = this;
    if (g && g.out) g.players.forEach(function (pl, seat) { locked[pl.color] = !L.unlocked(g, seat); });
    for (var h = 0; h < 4; h++) {
      L.HOME[h].forEach(function (cell) {
        c.fillStyle = COLORS[h].main;
        c.fillRect(cell[0], cell[1], 1, 1);
        if (locked[h]) { c.fillStyle = 'rgba(20,20,30,0.45)'; c.fillRect(cell[0], cell[1], 1, 1); }
        c.strokeRect(cell[0], cell[1], 1, 1);
      });
      if (locked[h]) {
        var lc = L.HOME[h][2];
        self._padlock(c, lc[0] + 0.5, lc[1] + 0.5);
        c.lineWidth = 0.035; c.strokeStyle = '#cbc6de';
      }
    }
    // centre
    var tri = [
      [[6, 6], [6, 9]], [[6, 6], [9, 6]], [[9, 6], [9, 9]], [[6, 9], [9, 9]]
    ];
    tri.forEach(function (t, i) {
      c.beginPath();
      c.moveTo(t[0][0], t[0][1]); c.lineTo(t[1][0], t[1][1]); c.lineTo(7.5, 7.5); c.closePath();
      c.fillStyle = COLORS[i].main; c.fill();
      c.strokeStyle = 'rgba(0,0,0,0.25)'; c.lineWidth = 0.03; c.stroke();
    });
    c.strokeStyle = '#2e2a6e';
    c.lineWidth = 0.08;
    c.strokeRect(0.04, 0.04, 14.92, 14.92);
  };

  /** Small upright padlock centred on (x, y), drawn the right way up whatever the board rotation. */
  Board.prototype._padlock = function (c, x, y) {
    c.save();
    c.translate(x, y);
    c.rotate(this.rot * Math.PI / 2);
    c.lineWidth = 0.09;
    c.strokeStyle = '#fff';
    c.beginPath(); c.arc(0, -0.08, 0.17, Math.PI, 0); c.stroke();
    roundRect(c, -0.27, -0.08, 0.54, 0.4, 0.07);
    c.fillStyle = '#fff'; c.fill();
    c.fillStyle = '#333';
    circle(c, 0, 0.1, 0.06); c.fill();
    c.restore();
  };

  function drawToken(c, x, y, col, s, hi, now) {
    var r = 0.36 * s;
    c.fillStyle = 'rgba(0,0,0,0.28)';
    c.beginPath(); c.ellipse(x, y + r * 0.55, r * 0.95, r * 0.45, 0, 0, Math.PI * 2); c.fill();
    if (hi) {
      var pr = r * (1.35 + 0.18 * Math.sin(now / 140));
      circle(c, x, y - r * 0.15, pr);
      c.fillStyle = 'rgba(255,255,255,0.55)'; c.fill();
      c.lineWidth = 0.07; c.strokeStyle = '#222'; c.stroke();
    }
    var cy = y - r * 0.15;
    circle(c, x, cy, r); c.fillStyle = col.dark; c.fill();
    circle(c, x, cy - r * 0.06, r * 0.84); c.fillStyle = col.main; c.fill();
    circle(c, x, cy - r * 0.06, r * 0.48); c.fillStyle = '#fff'; c.fill();
    circle(c, x, cy - r * 0.06, r * 0.3); c.fillStyle = col.main; c.fill();
    circle(c, x - r * 0.3, cy - r * 0.38, r * 0.16); c.fillStyle = 'rgba(255,255,255,0.7)'; c.fill();
  }

  function ease(t) { return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2; }

  /** Where every token should be drawn right now, taking the running animation into account. */
  Board.prototype._positions = function (now) {
    var g = this.game, out = [], a = this.anim, self = this;
    var ev = a && a.ev, el = a ? now - a.t0 : 0, moveDur = 0, steps = null;
    if (ev) {
      steps = ev.path ? ev.path.slice() : [ev.to];
      moveDur = steps.length * STEP_MS;
      if (el > moveDur + 520) { this.anim = null; ev = null; }
    }
    g.players.forEach(function (pl, seat) {
      g.tokens[seat].forEach(function (p, tok) {
        var o = { seat: seat, tok: tok, color: pl.color, p: p, x: 0, y: 0, s: 1, free: true, lift: 0 };
        var pos = L.cellOf(pl.color, p, tok);
        if (ev && ev.seat === seat && ev.tok === tok && el < moveDur) {
          var i = Math.floor(el / STEP_MS), f = (el % STEP_MS) / STEP_MS;
          var prev = i === 0 ? ev.from : steps[i - 1];
          var A = L.cellOf(pl.color, prev, tok), B = L.cellOf(pl.color, steps[i], tok), e = ease(f);
          pos = [A[0] + (B[0] - A[0]) * e, A[1] + (B[1] - A[1]) * e];
          o.lift = Math.sin(Math.PI * f) * 0.35;
          o.free = false;
        }
        if (ev && ev.captured) {
          ev.captured.forEach(function (cap) {
            if (cap.seat !== seat || cap.tok !== tok) return;
            var C = L.cellOf(pl.color, cap.from, tok);
            if (el < moveDur) { pos = C; }
            else {
              var t = Math.min(1, (el - moveDur) / 450), e2 = ease(t), Y = L.cellOf(pl.color, -1, tok);
              pos = [C[0] + (Y[0] - C[0]) * e2, C[1] + (Y[1] - C[1]) * e2];
              o.lift = Math.sin(Math.PI * t) * 0.8;
              o.free = false;
            }
          });
        }
        o.x = pos[0]; o.y = pos[1];
        out.push(o);
      });
    });
    // spread out tokens that share a square
    var groups = {};
    out.forEach(function (o) {
      if (!o.free || o.p === -1) return;
      var key = o.x.toFixed(2) + ',' + o.y.toFixed(2);
      (groups[key] = groups[key] || []).push(o);
    });
    Object.keys(groups).forEach(function (k) {
      var grp = groups[k], n = grp.length;
      if (n < 2) return;
      var off = n === 2 ? [[-0.2, 0], [0.2, 0]] : [[-0.2, -0.2], [0.2, -0.2], [-0.2, 0.2], [0.2, 0.2]];
      grp.forEach(function (o, i) {
        var d = off[i % off.length];
        o.x += d[0]; o.y += d[1]; o.s = n === 2 ? 0.78 : 0.64;
      });
    });
    void self;
    return out;
  };

  Board.prototype.draw = function (now) {
    var c = this.ctx, u = (this.px * this.dpr) / 15;
    c.setTransform(1, 0, 0, 1, 0, 0);
    c.clearRect(0, 0, this.cv.width, this.cv.height);
    c.setTransform(u, 0, 0, u, 0, 0);
    c.translate(7.5, 7.5); c.rotate(-this.rot * Math.PI / 2); c.translate(-7.5, -7.5);
    this._drawStatic(c, now);
    var g = this.game;
    if (!g) return;
    var pos = this._positions(now);
    var hiSeat = g.turn, hi = this.anim ? [] : this.highlight, rot = this.rot;
    // draw lower tokens first, moving ones last
    pos.sort(function (a, b) {
      var ay = rotCCW(a.x, a.y, rot)[1], by = rotCCW(b.x, b.y, rot)[1];
      return (a.free ? 0 : 100) + ay - ((b.free ? 0 : 100) + by);
    });
    this.drawn = [];
    for (var i = 0; i < pos.length; i++) {
      var o = pos[i];
      var isHi = o.seat === hiSeat && hi.indexOf(o.tok) >= 0;
      // keep the "lift" pointing up on screen whatever the rotation
      var up = rotCW(7.5, 7.5 - o.lift, rot), base = rotCW(7.5, 7.5, rot);
      var dx = up[0] - base[0], dy = up[1] - base[1];
      drawToken(c, o.x + dx, o.y + dy, COLORS[o.color], o.s * (1 + o.lift * 0.25), isHi, now);
      this.drawn.push({ seat: o.seat, tok: o.tok, x: o.x, y: o.y, hi: isHi });
    }
  };

  Board.prototype._tap = function (e) {
    if (!this.onTap || !this.highlight.length || this.anim) return;
    var r = this.cv.getBoundingClientRect();
    var vx = (e.clientX - r.left) / r.width * 15, vy = (e.clientY - r.top) / r.height * 15;
    var p = rotCW(vx, vy, this.rot);
    var best = null, bd = 0.9;
    this.drawn.forEach(function (d) {
      if (!d.hi) return;
      var dist = Math.hypot(d.x - p[0], d.y - p[1]);
      if (dist < bd) { bd = dist; best = d; }
    });
    if (best) { e.preventDefault(); this.onTap(best.tok); }
  };

  root.Board = Board;
})(window);
