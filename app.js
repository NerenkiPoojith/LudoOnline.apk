/* App controller: screens, rooms (create / join by code), host logic, voice wiring.
 *
 * Online model: the room lives on a public MQTT relay under <prefix>/<CODE>/...
 *   state     retained JSON of the whole room (lobby + game), with a sequence number
 *   cmd       requests from players (join, roll, move, ...)
 *   p/<id>    retained presence of each player (cleared by MQTT "last will" on disconnect)
 *   sig/<id>  voice-chat signalling addressed to one player
 * The host is the earliest-joined human who is online. Only the host applies
 * commands and publishes new state, so every phone sees the same game. If the
 * host drops, the next player takes over automatically from the saved state.
 */
(function () {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const $$ = (s) => Array.prototype.slice.call(document.querySelectorAll(s));
  const L = window.Ludo, Board = window.Board, Voice = window.Voice, CFG = window.LUDO_CONFIG;
  const Bridge = window.AndroidBridge || null;
  const COLORS = Board.COLORS;
  const COLORSETS = { 1: [0], 2: [0, 2], 3: [0, 1, 2], 4: [0, 1, 2, 3] };
  const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const IDLE_MS = 30000, OFFLINE_GRACE = 3000, PRESENCE_TTL = 50000;

  // ---------- storage & identity ----------
  const qs = new URLSearchParams(location.search);
  const KEY = 'ludo' + (qs.get('as') ? ':' + qs.get('as') : '') + ':';
  function sget(k, d) { try { const v = localStorage.getItem(KEY + k); return v === null ? d : JSON.parse(v); } catch (e) { return d; } }
  function sset(k, v) { try { localStorage.setItem(KEY + k, JSON.stringify(v)); } catch (e) { /* ignore */ } }
  function rid(n) {
    const a = new Uint8Array(n); crypto.getRandomValues(a);
    return Array.prototype.map.call(a, (x) => (x % 36).toString(36)).join('');
  }
  function genCode() {
    const a = new Uint8Array(6); crypto.getRandomValues(a);
    return Array.prototype.map.call(a, (x) => CODE_CHARS[x % CODE_CHARS.length]).join('');
  }
  /** Roll with the game's weighted odds (see Ludo.diceWeights), using the secure random generator. */
  function rollDie(weights) { const a = new Uint32Array(1); crypto.getRandomValues(a); return L.pickFace(weights, a[0] / 4294967296); }
  function cleanName(s) { return String(s || '').replace(/[\u0000-\u001f<>]/g, '').trim().slice(0, 14); }
  function esc(s) { return String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }
  function parse(t) { try { return JSON.parse(t); } catch (e) { return null; } }
  function clone(o) { return JSON.parse(JSON.stringify(o)); }
  function initial(n) { return esc((String(n || '?').trim()[0] || '?').toUpperCase()); }
  function ordinal(n) { return n + (['th', 'st', 'nd', 'rd'][n] || 'th'); }

  const me = { id: sget('pid', null), name: sget('name', '') };
  if (!me.id) { me.id = rid(12); sset('pid', me.id); }

  // ---------- session ----------
  let R = freshSession();
  function freshSession() {
    return {
      mode: null, code: null, client: null, broker: null, state: null, presence: {},
      connected: false, synced: false, pending: null, busyUntil: 0, lastChange: 0,
      joining: false, joinAt: 0, lastSeenEv: -1, diceAnim: null, flash: null, overShown: null,
      rollSeq: null, moveSeq: null, lastBeat: 0, lastVoicePeers: 0, prevMyTurn: false, leaving: false
    };
  }

  // ---------- sounds ----------
  const Sfx = {
    on: sget('sfx', true), ctx: null,
    c() {
      if (!this.ctx) { const AC = window.AudioContext || window.webkitAudioContext; if (AC) this.ctx = new AC(); }
      if (this.ctx && this.ctx.state === 'suspended') this.ctx.resume();
      return this.ctx;
    },
    beep(f, d, type, v, delay) {
      if (!this.on) return;
      const c = this.c(); if (!c) return;
      const t = c.currentTime + (delay || 0), o = c.createOscillator(), g = c.createGain();
      o.type = type || 'sine'; o.frequency.setValueAtTime(f, t);
      g.gain.setValueAtTime(v || 0.12, t); g.gain.exponentialRampToValueAtTime(0.001, t + d);
      o.connect(g); g.connect(c.destination); o.start(t); o.stop(t + d + 0.03);
    },
    roll() { for (let i = 0; i < 5; i++) this.beep(260 + Math.random() * 500, 0.045, 'square', 0.04, i * 0.075); },
    steps(n) { for (let i = 0; i < n; i++) this.beep(620 + i * 25, 0.05, 'triangle', 0.08, 0.12 + i * 0.13); },
    capture(d) { this.beep(520, 0.16, 'sawtooth', 0.07, d); this.beep(240, 0.3, 'sawtooth', 0.07, d + 0.14); },
    home(d) { [523, 659, 784, 1046].forEach((f, i) => this.beep(f, 0.15, 'triangle', 0.11, d + i * 0.09)); },
    turn() { this.beep(880, 0.12, 'sine', 0.1); this.beep(1175, 0.18, 'sine', 0.1, 0.12); }
  };
  function vibrate(ms) { try { if (Bridge) Bridge.vibrate(ms); else if (navigator.vibrate) navigator.vibrate(ms); } catch (e) { /* ignore */ } }

  // ---------- UI helpers ----------
  let screen = 'home';
  function show(id) {
    if (screen === id) return;
    screen = id;
    $$('.screen').forEach((s) => s.classList.toggle('on', s.id === id));
    if (id === 'game') { layoutBoard(); }
    try { if (Bridge) Bridge.keepScreenOn(id === 'game' || id === 'lobby'); } catch (e) { /* ignore */ }
    if (id === 'home') refreshHome();
  }
  let toastTimer = null;
  function toast(msg, ms) {
    const t = $('#toast'); t.textContent = msg; t.classList.add('show');
    clearTimeout(toastTimer); toastTimer = setTimeout(() => t.classList.remove('show'), ms || 2200);
  }
  let modalKind = null;
  function modal(html, buttons, kind) {
    $('#modalBody').innerHTML = html;
    const box = $('#modalBtns'); box.innerHTML = '';
    (buttons || [{ label: 'OK' }]).forEach((b) => {
      const el = document.createElement('button');
      el.className = 'btn ' + (b.cls || '');
      el.textContent = b.label;
      el.onclick = () => { closeModal(); if (b.fn) b.fn(); };
      box.appendChild(el);
    });
    modalKind = kind || 'info';
    $('#modal').classList.remove('hidden');
  }
  function closeModal() { $('#modal').classList.add('hidden'); modalKind = null; }
  function alertModal(title, text) { modal('<h3>' + esc(title) + '</h3><p>' + esc(text) + '</p>'); }
  let busyCancel = null;
  function busy(text, onCancel) { $('#busyText').textContent = text; busyCancel = onCancel; $('#busy').classList.remove('hidden'); }
  function unbusy() { $('#busy').classList.add('hidden'); busyCancel = null; }
  $('#busyCancel').onclick = () => { const f = busyCancel; unbusy(); if (f) f(); };

  // ---------- home ----------
  const nameInput = $('#nameInput');
  nameInput.value = me.name;
  function updateNameAvatar() { $('#nameAvatar').innerHTML = me.name ? initial(me.name) : '?'; }
  updateNameAvatar();
  nameInput.addEventListener('input', () => { me.name = cleanName(nameInput.value); sset('name', me.name); updateNameAvatar(); if (invite) refreshHome(); });
  nameInput.addEventListener('keydown', (e) => { if (e.key === 'Enter' && invite) $('#btnInvite').onclick(); });
  function requireName() {
    me.name = cleanName(nameInput.value);
    if (!me.name) { show('home'); nameInput.focus(); toast('Enter your name first'); return false; }
    sset('name', me.name);
    return true;
  }
  // Invite links (website): ...?room=ABC123 shows a "Join room ABC123" button on the home screen.
  let invite = String(qs.get('room') || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
  if (invite.length !== 6) invite = '';
  function clearInvite() {
    if (!invite) return;
    invite = '';
    try { history.replaceState(null, '', location.pathname + location.search.replace(/([?&])room=[^&]*&?/, '$1').replace(/[?&]$/, '')); } catch (e) { /* ignore */ }
    refreshHome();
  }
  function refreshHome() {
    const last = sget('last', null), b = $('#btnRejoin');
    if (!invite && last && last.code && Date.now() - last.t < 3 * 3600e3) { b.textContent = 'Rejoin room ' + last.code; b.classList.remove('hidden'); }
    else b.classList.add('hidden');
    $('#btnInvite').classList.toggle('hidden', !invite);
    $('#inviteHint').classList.toggle('hidden', !invite);
    $('#btnCreate').classList.toggle('primary', !invite);
    if (invite) {
      $('#btnInvite').textContent = 'Join room ' + invite;
      $('#inviteHint').textContent = me.name ? "You're invited! Tap Join to play." : "You're invited! Enter your name, then tap Join.";
    }
  }
  $('#btnInvite').onclick = () => { if (invite && requireName()) joinRoom(invite); };
  $('#btnCreate').onclick = () => { if (requireName()) createRoom(); };
  $('#btnJoin').onclick = () => { if (!requireName()) return; show('join'); $('#codeInput').value = ''; setTimeout(() => $('#codeInput').focus(), 50); };
  $('#btnRejoin').onclick = () => { const last = sget('last', null); if (last && requireName()) joinRoom(last.code); };
  $('#btnOffline').onclick = () => { show('offline'); renderOfflineSetup(); };
  $$('[data-back]').forEach((b) => { b.onclick = () => show('home'); });
  $('#codeInput').addEventListener('input', (e) => { e.target.value = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 6); });
  $('#codeInput').addEventListener('keydown', (e) => { if (e.key === 'Enter') joinRoom($('#codeInput').value); });
  $('#btnJoinGo').onclick = () => joinRoom($('#codeInput').value);

  // ---------- offline setup ----------
  let offlineCfg = sget('offline', null) || {
    n: 2, seats: [{ name: '', bot: false }, { name: 'Computer', bot: true }, { name: 'Computer 2', bot: true }, { name: 'Computer 3', bot: true }]
  };
  function renderOfflineSetup() {
    $$('#npSeg button').forEach((b) => b.classList.toggle('on', +b.dataset.n === offlineCfg.n));
    const set = COLORSETS[offlineCfg.n];
    let html = '';
    for (let i = 0; i < offlineCfg.n; i++) {
      const s = offlineCfg.seats[i], col = COLORS[set[i]];
      const nm = s.name || (i === 0 ? me.name : '') || '';
      html += '<div class="seat"><span class="dot" style="background:' + col.main + '"></span>' +
        '<input data-seat="' + i + '" maxlength="14" value="' + esc(nm) + '" placeholder="' + col.name + ' player">' +
        '<button class="kind' + (s.bot ? ' bot' : '') + '" data-kind="' + i + '">' + (s.bot ? 'Computer' : 'Human') + '</button></div>';
    }
    $('#seatList').innerHTML = html;
  }
  $('#npSeg').addEventListener('click', (e) => { const b = e.target.closest('button'); if (!b) return; offlineCfg.n = +b.dataset.n; renderOfflineSetup(); });
  $('#seatList').addEventListener('input', (e) => { const i = e.target.dataset.seat; if (i !== undefined) offlineCfg.seats[i].name = cleanName(e.target.value); });
  $('#seatList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kind]'); if (!b) return;
    const s = offlineCfg.seats[b.dataset.kind]; s.bot = !s.bot;
    renderOfflineSetup();
  });
  $('#btnOfflineStart').onclick = () => { sset('offline', offlineCfg); startLocal(offlineCfg); };

  function startLocal(cfg) {
    endSession(false);
    R.mode = 'local';
    const set = COLORSETS[cfg.n];
    const members = cfg.seats.slice(0, cfg.n).map((x, i) => ({
      id: 'local' + i, bot: !!x.bot,
      name: cleanName(x.name) || (x.bot ? 'Computer' : (i === 0 && me.name) || COLORS[set[i]].name)
    }));
    const g = L.create(members.map((m, i) => ({ id: m.id, name: m.name, color: set[i], bot: m.bot })));
    applyState({ v: 1, code: null, seq: 1, phase: 'playing', members: members, game: g });
  }

  // ---------- relay connection ----------
  function T(code, t) { return CFG.topicPrefix + '/' + code + '/' + t; }
  function pubOpts(retain, expiry) {
    const o = { qos: 1, retain: !!retain };
    if (retain && R.broker && R.broker.v === 5) o.properties = { messageExpiryInterval: expiry || 6 * 3600 };
    return o;
  }
  function openClient(b, code) {
    return new Promise((resolve, reject) => {
      let c;
      try {
        c = mqtt.connect(b.url, {
          protocolVersion: b.v, clean: true, keepalive: 20, reconnectPeriod: 2500, connectTimeout: 8000,
          clientId: 'lo_' + me.id.slice(0, 8) + '_' + rid(5),
          will: { topic: T(code, 'p/' + me.id), payload: '', qos: 1, retain: true }
        });
      } catch (e) { reject(e); return; }
      let done = false;
      const timer = setTimeout(() => { if (!done) { done = true; c.end(true); reject(new Error('timeout')); } }, 9000);
      c.once('connect', () => { if (done) return; done = true; clearTimeout(timer); resolve(c); });
    });
  }
  function waitForState(c, code, ms) {
    return new Promise((resolve) => {
      const topic = T(code, 'state');
      let done = false;
      const finish = (s) => { if (done) return; done = true; c.removeListener('message', onMsg); clearTimeout(timer); resolve(s); };
      const onMsg = (t, payload) => { if (t !== topic) return; const s = parse(payload.toString()); if (s && s.code === code) finish(s); };
      const timer = setTimeout(() => finish(null), ms);
      c.on('message', onMsg);
      c.subscribe(topic, { qos: 1 }, () => {
        const ask = () => { if (!done) c.publish(T(code, 'cmd'), JSON.stringify({ t: 'sync', from: me.id }), { qos: 1 }); };
        setTimeout(ask, 300); setTimeout(ask, 2000);
      });
    });
  }

  function createRoom() {
    let cancelled = false;
    busy('Creating room…', () => { cancelled = true; });
    const code = genCode();
    (function attempt(i) {
      if (cancelled) return;
      if (i >= CFG.brokers.length) { unbusy(); alertModal('Could not connect', 'Check your internet connection and try again.'); return; }
      openClient(CFG.brokers[i], code).then((c) => {
        if (cancelled) { c.end(true); return; }
        startSession(c, i, code);
        R.synced = true;
        unbusy();
        commit({ v: 1, code: code, seq: 1, phase: 'lobby', members: [{ id: me.id, name: me.name }], game: null });
      }, () => attempt(i + 1));
    })(0);
  }

  function joinRoom(raw) {
    const code = String(raw || '').toUpperCase().replace(/[^A-Z0-9]/g, '');
    if (code.length !== 6) { toast('Room codes have 6 characters'); return; }
    if (!requireName()) return;
    let cancelled = false, reached = false;
    busy('Looking for room ' + code + '…', () => { cancelled = true; });
    (function attempt(i) {
      if (cancelled) return;
      if (i >= CFG.brokers.length) {
        unbusy();
        if (reached) alertModal('Room not found', 'Check the code with your friend, and make sure you both have the latest version of the app. A room closes when everyone has left it.');
        else alertModal('Could not connect', 'Check your internet connection and try again.');
        return;
      }
      openClient(CFG.brokers[i], code).then((c) => {
        reached = true;
        if (cancelled) { c.end(true); return; }
        waitForState(c, code, 4000).then((s) => {
          if (cancelled) { c.end(true); return; }
          if (!s) { c.end(true); attempt(i + 1); return; }
          startSession(c, i, code);
          R.synced = true;
          unbusy();
          if (code === invite) clearInvite();
          R.lastSeenEv = s.game && s.game.ev ? s.game.ev.id : -1;
          const m = s.members.find((x) => x.id === me.id);
          if (!m && s.phase !== 'lobby') { endSession(false); alertModal('Game already started', 'This room is in the middle of a game. Ask your friend to start a new room.'); return; }
          if (!m && s.members.length >= 4) { endSession(false); alertModal('Room is full', 'This room already has 4 players.'); return; }
          if (!m) { R.joining = true; R.joinAt = Date.now(); }
          applyState(s);
          send({ t: 'join', name: me.name });
        });
      }, () => attempt(i + 1));
    })(0);
  }

  function startSession(c, brokerIdx, code) {
    endSession(false);
    R.mode = 'online'; R.client = c; R.broker = CFG.brokers[brokerIdx]; R.code = code; R.connected = true;
    c.on('message', onMessage);
    c.on('connect', () => {
      R.connected = true; R.synced = false;
      setTimeout(() => { if (R.client === c) R.synced = true; }, 3000);
      publishPresence(); updateConn();
      setTimeout(() => { if (R.client === c) c.publish(T(code, 'cmd'), JSON.stringify({ t: 'sync', from: me.id }), { qos: 1 }); }, 500);
    });
    c.on('offline', () => { R.connected = false; updateConn(); });
    c.on('close', () => { R.connected = false; updateConn(); });
    c.subscribe([T(code, 'state'), T(code, 'cmd'), T(code, 'p/+'), T(code, 'sig/' + me.id)], { qos: 1 });
    publishPresence();
    sset('last', { code: code, t: Date.now() });
    Voice.init({ myId: me.id, send: sendSignal, onChange: onVoiceChange });
    updateConn();
  }

  function endSession(graceful) {
    Voice.closeAll();
    try { if (Bridge) Bridge.setCallAudio(false); } catch (e) { /* ignore */ }
    const c = R.client, code = R.code;
    if (c) {
      if (graceful && R.connected) c.publish(T(code, 'p/' + me.id), '', { qos: 1, retain: true });
      setTimeout(() => c.end(), graceful ? 600 : 0);
    }
    if (graceful) sset('last', null);
    R = freshSession();
    board.reset();
    closeModal();
  }

  function publishPresence() {
    if (!R.client || !R.connected) return;
    R.lastBeat = Date.now();
    R.client.publish(T(R.code, 'p/' + me.id), JSON.stringify({ name: me.name, t: Date.now() }), pubOpts(true, 600));
  }
  function sendSignal(to, msg) {
    if (!R.client) return;
    msg.from = me.id;
    R.client.publish(T(R.code, 'sig/' + to), JSON.stringify(msg), { qos: 1 });
  }

  function onMessage(topic, payload, packet) {
    const base = T(R.code, '');
    if (topic.indexOf(base) !== 0) return;
    const sub = topic.slice(base.length), txt = payload.toString();
    if (sub === 'state') {
      R.synced = true;
      if (!txt) return;
      const s = parse(txt);
      if (s && s.code === R.code && (!R.state || s.seq > R.state.seq)) applyState(s);
    } else if (sub === 'cmd') {
      const c = parse(txt);
      if (!c || !c.from) return;
      if (c.t === 'sync') {
        // someone joined or reconnected: re-announce myself, and the host re-sends the room
        if (c.from !== me.id) { publishPresence(); if (amHost() && R.state && member(me.id)) R.client.publish(T(R.code, 'state'), JSON.stringify(R.state), pubOpts(true)); }
        return;
      }
      if (amHost()) { delete c.auto; hostApply(c); }
    } else if (sub.indexOf('p/') === 0) {
      const id = sub.slice(2);
      if (!txt) delete R.presence[id];
      else {
        const p = parse(txt) || {};
        const stale = packet && packet.retain && p.t && Date.now() - p.t > 60000;
        R.presence[id] = { seen: stale ? 0 : Date.now(), name: p.name };
      }
      presenceChanged();
    } else if (sub === 'sig/' + me.id) {
      const m = parse(txt);
      if (m && m.from) Voice.handle(m.from, m);
    }
  }

  function isOnline(id) {
    if (R.mode === 'local') return true;
    if (id === me.id) return R.connected;
    const p = R.presence[id];
    return !!p && Date.now() - p.seen < PRESENCE_TTL;
  }
  function member(id) { return R.state ? R.state.members.find((m) => m.id === id) : null; }
  function hostId() {
    const s = R.state;
    if (!s) return null;
    if (R.mode === 'local') return me.id;
    for (const m of s.members) if (!m.bot && !m.left && isOnline(m.id)) return m.id;
    return null;
  }
  function amHost() { return R.mode === 'local' || (R.connected && R.synced && hostId() === me.id); }
  function seatOf(g, id) { return g ? g.players.findIndex((p) => p.id === id) : -1; }

  function send(cmd) {
    if (!R.state) return;
    cmd.from = me.id;
    cmd.seq = R.state.seq;
    if (amHost()) { hostApply(cmd); return; }
    if (!R.client) return;
    R.pending = { cmd: cmd, at: Date.now(), tries: 1, seq: R.state.seq };
    R.client.publish(T(R.code, 'cmd'), JSON.stringify(cmd), { qos: 1 });
  }

  function commit(s) {
    applyState(s);
    if (R.mode === 'online' && R.client) R.client.publish(T(R.code, 'state'), JSON.stringify(s), pubOpts(true));
  }

  // ---------- host: the only place the room state changes ----------
  function botName(s) {
    for (let i = 1; i <= 4; i++) { const n = 'Computer ' + i; if (!s.members.some((m) => m.name === n)) return n; }
    return 'Computer';
  }
  function canAct(s, c) {
    const g = s.game;
    if (!g || s.phase !== 'playing' || g.over) return false;
    if (c.auto) return true;
    if (c.seq !== R.state.seq) return false;
    const pl = g.players[g.turn];
    if (R.mode === 'local') return !pl.bot;
    return pl.id === c.from && !pl.left;
  }
  function hostApply(c) {
    if (!R.state) return false;
    const s = clone(R.state), g = s.game, from = c.from;
    const m = s.members.find((x) => x.id === from);
    const boss = c.auto || from === hostId() || R.mode === 'local';
    let ok = false;
    switch (c.t) {
      case 'join': {
        const nm = cleanName(c.name) || 'Player';
        if (m) {
          if (m.name !== nm) { m.name = nm; if (g) g.players.forEach((p) => { if (p.id === from) p.name = nm; }); ok = true; }
          if (m.left && g && !g.over) {
            m.left = false; g.players.forEach((p) => { if (p.id === from) p.left = false; }); ok = true;
          }
        } else if (s.phase === 'lobby' && s.members.length < 4) {
          s.members.push({ id: from, name: nm }); ok = true;
        }
        break;
      }
      case 'leave':
        if (!m) break;
        if (s.phase === 'lobby') { s.members = s.members.filter((x) => x.id !== from); ok = true; }
        else if (g) {
          m.left = true;
          const seat = seatOf(g, from);
          if (seat >= 0 && !g.over) L.leave(g, seat);
          if (g.over) s.phase = 'over';
          ok = true;
        }
        break;
      case 'kick':
        if (s.phase !== 'lobby' || !boss) break;
        s.members = s.members.filter((x) => x.id !== c.id); ok = true;
        break;
      case 'addbot':
        if (s.phase !== 'lobby' || !boss || s.members.length >= 4) break;
        s.members.push({ id: 'bot-' + rid(6), name: botName(s), bot: true }); ok = true;
        break;
      case 'start': {
        if (s.phase !== 'lobby' || !boss || s.members.length < 2) break;
        const set = COLORSETS[s.members.length];
        s.game = L.create(s.members.map((x, i) => ({ id: x.id, name: x.name, color: set[i], bot: !!x.bot })));
        s.members.forEach((x) => { delete x.left; });
        s.phase = 'playing'; ok = true;
        break;
      }
      case 'roll':
        if (canAct(s, c) && L.roll(g, rollDie(L.diceWeights(g)))) ok = true;
        break;
      case 'move':
        if (canAct(s, c) && L.move(g, c.tok, c.home !== false)) { ok = true; if (g.over) s.phase = 'over'; }
        break;
      case 'again':
        if (s.phase !== 'over' || !boss) break;
        s.members = s.members.filter((x) => !x.left); s.game = null; s.phase = 'lobby'; ok = true;
        break;
    }
    if (!ok) return false;
    s.seq = R.state.seq + 1;
    commit(s);
    return true;
  }

  function hostTick() {
    const s = R.state;
    if (!s || s.phase !== 'playing' || !amHost()) return;
    const g = s.game;
    if (!g || g.over) return;
    const now = Date.now();
    if (now < R.busyUntil) return;
    const pl = g.players[g.turn];
    let auto = pl.bot || pl.left;
    if (!auto && R.mode === 'online') {
      auto = isOnline(pl.id) ? now - R.lastChange > IDLE_MS : now - R.lastChange > OFFLINE_GRACE;
    }
    if (!g.rolled) { if (auto) hostApply({ t: 'roll', auto: true }); }
    else if (auto) { const pick = L.choose(g); hostApply({ t: 'move', tok: pick.tok, home: pick.home, auto: true }); }
    else if (L.singleChoice(g)) hostApply({ t: 'move', tok: L.movable(g)[0], auto: true });
  }

  function clientTick() {
    if (R.mode !== 'online' || !R.client) return;
    const now = Date.now();
    if (now - R.lastBeat > 15000) publishPresence();
    if (R.pending) {
      if (amHost()) { const c = R.pending.cmd; R.pending = null; hostApply(c); }
      else if (R.connected && now - R.pending.at > 3000) {
        if (R.pending.tries >= 6 && R.pending.cmd.t !== 'join') { R.pending = null; R.rollSeq = null; R.moveSeq = null; R.diceAnim = null; renderGame(); }
        else { R.pending.at = now; R.pending.tries++; R.client.publish(T(R.code, 'cmd'), JSON.stringify(R.pending.cmd), { qos: 1 }); }
      }
    }
    if (now - R.lastVoicePeers > 5000) updateVoicePeers();
    if (R.joining && screen === 'lobby') renderLobby();
  }

  // ---------- state → screen ----------
  function applyState(s) {
    const prev = R.state;
    R.state = s;
    R.lastChange = Date.now();
    const g = s.game;
    if (g && g.ev) {
      if (R.lastSeenEv >= 0 && g.ev.id > R.lastSeenEv) onEvent(g.ev, g);
      if (g.ev.id !== R.lastSeenEv) R.busyUntil = Date.now() + L.animMs(g.ev) + 350;
      R.lastSeenEv = g.ev.id;
    } else R.lastSeenEv = 0;
    if (R.pending && s.seq !== R.pending.seq && (R.pending.cmd.t !== 'join' || member(me.id))) R.pending = null;
    if (R.joining && member(me.id)) R.joining = false;
    if (prev && prev.phase !== s.phase && s.phase === 'lobby') { closeModal(); board.reset(); R.overShown = null; }
    if (modalKind === 'choice' && (!prev || prev.seq !== s.seq)) closeModal();   // the turn moved on (e.g. timed out)
    route();
  }

  function onEvent(ev, g) {
    const pl = g.players[ev.seat], name = pl ? pl.name : '';
    const mine = pl && isMine(pl);
    if (ev.type === 'roll') {
      const da = R.diceAnim;
      if (da && da.seat === ev.seat && da.until === Infinity) da.until = Math.max(Date.now(), da.t0 + 450);
      else { R.diceAnim = { seat: ev.seat, until: Date.now() + 450, t0: Date.now() }; Sfx.roll(); }
      if (ev.result === 'three6') flash('Three 6s in a row — ' + (mine && R.mode === 'online' ? 'your' : name + "'s") + ' turn is lost', 1800);
      else if (ev.result === 'nomove') flash(name + ' rolled ' + ev.dice + ' — no moves' + (ev.dice === 6 ? ', roll again' : ''), 1400);
    } else if (ev.type === 'move') {
      const steps = ev.path ? ev.path.length : 1, dur = (steps * 130) / 1000;
      Sfx.steps(steps);
      if (ev.opened) {
        setTimeout(() => toast(mine && R.mode === 'online' ? 'All 4 tokens out — your home path is open!' : name + "'s home path is open!", 2600), dur * 1000);
      } else if (ev.forced && mine) {
        const left = 4 - L.outCount(g, ev.seat), need = [];
        if (left > 0) need.push('bring out ' + left + ' more token' + (left === 1 ? '' : 's'));
        if (!L.kills(g, ev.seat)) need.push('capture an opponent token');
        setTimeout(() => toast('Home path locked — first ' + need.join(' and ') + '. Going round again!', 3400), dur * 1000);
      }
      if (ev.captured.length) {
        Sfx.capture(dur);
        const victims = ev.captured.map((c) => g.players[c.seat].name).filter((v, i, a) => a.indexOf(v) === i).join(' & ');
        setTimeout(() => toast(name + ' captured ' + victims + '!'), dur * 1000);
        if (ev.captured.some((c) => isMine(g.players[c.seat]))) setTimeout(() => vibrate(120), dur * 1000);
      }
      if (ev.home) Sfx.home(dur);
      if (ev.finished) setTimeout(() => toast(name + ' finished ' + ordinal(g.ranks.indexOf(ev.seat) + 1) + '!', 2600), dur * 1000);
    } else if (ev.type === 'leave') {
      toast(name + ' left — the computer plays for them');
    }
  }
  function flash(text, ms) { R.flash = { text: text, until: Date.now() + ms }; setTimeout(renderStatus, ms + 20); }

  function route() {
    const s = R.state;
    if (!s || R.leaving) return;
    if (R.mode === 'online' && !R.joining && !member(me.id)) {
      endSession(true);
      show('home');
      alertModal('Removed from room', 'You are no longer in this room.');
      return;
    }
    if (s.phase === 'lobby') { show('lobby'); renderLobby(); }
    else { show('game'); renderGame(); }
    renderVoiceButtons();
    updateVoicePeers();
  }

  function presenceChanged() {
    if (screen === 'lobby') renderLobby();
    if (screen === 'game') renderGame();
    updateVoicePeers();
  }

  function updateConn() {
    $$('.conn').forEach((d) => {
      d.classList.toggle('hidden', R.mode !== 'online');
      d.classList.toggle('ok', R.connected);
      d.classList.toggle('bad', !R.connected);
    });
  }

  // ---------- lobby ----------
  function voiceLabel(id) {
    if (!Voice.supported) return '';
    if (id === me.id) return Voice.mic ? 'mic on' : 'mic off';
    const st = Voice.peerState(id);
    return st === 'connected' ? 'voice connected' : st === 'failed' ? 'voice unavailable' : st ? 'connecting voice…' : '';
  }
  function renderLobby() {
    const s = R.state;
    if (!s) return;
    const codeHtml = (R.code || '').split('').map((ch) => '<b>' + esc(ch) + '</b>').join('');
    if ($('#lobbyCode').innerHTML !== codeHtml) $('#lobbyCode').innerHTML = codeHtml;
    const host = hostId(), iAmHost = host === me.id;
    const set = COLORSETS[Math.max(2, s.members.length)];
    let html = '';
    s.members.forEach((m, i) => {
      const col = COLORS[set[i]], online = m.bot || isOnline(m.id);
      const sub = m.bot ? 'Computer' : !online ? 'Offline' : (voiceLabel(m.id) || 'Ready');
      html += '<div class="member" style="--pc:' + col.main + '">' +
        '<div class="av" data-vid="' + esc(m.id) + '">' + (m.bot ? '🤖' : initial(m.name)) + '</div>' +
        '<div class="nm"><b>' + esc(m.name) + (m.id === me.id ? ' (you)' : '') + '</b><small>' + esc(sub.charAt(0).toUpperCase() + sub.slice(1)) + '</small></div>' +
        '<div class="tags">' + (m.id === host ? '<span class="tag host">Host</span>' : '') +
        (!online ? '<span class="tag off">Offline</span>' : '') +
        (iAmHost && m.id !== me.id ? '<button class="x" data-kick="' + esc(m.id) + '" aria-label="Remove">×</button>' : '') + '</div></div>';
    });
    for (let k = s.members.length; k < 4; k++) html += '<div class="member empty"><div class="av">+</div><div class="nm"><b>Open seat</b></div></div>';
    $('#memberList').innerHTML = html;

    const acts = $('#lobbyActions'), hint = $('#lobbyHint');
    let a = '';
    if (R.joining) {
      hint.textContent = Date.now() - R.joinAt > 6000 ? 'Waiting for the host to let you in… (the host must have the app open)' : 'Joining…';
    } else if (iAmHost) {
      if (s.members.length < 4) a += '<button class="btn small" data-act="addbot">+ Add computer player</button>';
      a += '<button class="btn primary" data-act="start"' + (s.members.length < 2 ? ' disabled' : '') + '>Start game</button>';
      hint.textContent = s.members.length < 2 ? 'Share the code. You need at least 2 players (add a computer to try it alone).' : 'Start when everyone is in. Up to 4 players.';
    } else {
      const h = member(host);
      hint.textContent = h ? 'Waiting for ' + h.name + ' to start the game…' : 'Waiting for the host to come back online…';
    }
    if (acts.dataset.html !== a) { acts.innerHTML = a; acts.dataset.html = a; }
  }
  $('#memberList').addEventListener('click', (e) => {
    const b = e.target.closest('[data-kick]');
    if (!b) return;
    const m = member(b.dataset.kick);
    if (!m) return;
    if (m.bot) { send({ t: 'kick', id: m.id }); return; }
    modal('<h3>Remove ' + esc(m.name) + '?</h3><p>They will be taken out of the room.</p>',
      [{ label: 'Remove', cls: 'danger', fn: () => send({ t: 'kick', id: m.id }) }, { label: 'Cancel', cls: 'ghost' }]);
  });
  $('#lobbyActions').addEventListener('click', (e) => {
    const b = e.target.closest('[data-act]');
    if (!b || b.disabled) return;
    send({ t: b.dataset.act });
  });
  /** Address of the website (this page when on the web, otherwise the configured one). */
  function webBase() {
    if (!Bridge && /^https?:$/.test(location.protocol)) return location.origin + location.pathname.replace(/index\.html$/, '');
    return CFG.webUrl || '';
  }
  function inviteLink() { const b = webBase(); return b ? b + '?room=' + R.code : ''; }
  function inviteText() {
    const link = inviteLink();
    return 'Join my Ludo game! Room code: ' + R.code +
      (link ? '\nPlay in your browser: ' + link : '') +
      '\nOr open the Ludo Online app and tap "Join with code".';
  }
  /** Copy with a hidden text box + execCommand: works in browsers that block the Clipboard API
   *  (embedded browsers, unfocused pages). Must run inside the tap/click. */
  function legacyCopy(text) {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.cssText = 'position:fixed;top:0;left:0;width:1px;height:1px;opacity:0;pointer-events:none';
    document.body.appendChild(ta);
    const prev = document.activeElement;
    ta.focus();
    ta.select();
    ta.setSelectionRange(0, text.length);
    let ok = false;
    try { ok = document.execCommand('copy'); } catch (e) { ok = false; }
    ta.remove();
    if (prev && prev.focus) prev.focus();
    return ok;
  }
  /** Last resort: show the text selected so the person can copy it themselves. */
  function showCopyBox(text, title) {
    modal('<h3>' + esc(title) + '</h3><p>This browser blocked copying. Press and hold (or Ctrl+C) to copy it:</p>' +
      '<textarea class="copybox" readonly rows="' + Math.min(5, text.split('\n').length + 1) + '">' + esc(text) + '</textarea>',
      [{ label: 'Done', cls: 'primary' }], 'copy');
    const box = document.querySelector('#modalBody .copybox');
    if (box) { box.focus(); box.select(); }
  }
  function copyText(text, msg, title) {
    const done = () => toast(msg);
    try { if (Bridge) { Bridge.copy(text); done(); return; } } catch (e) { /* ignore */ }
    if (legacyCopy(text)) { done(); return; }
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard.writeText(text).then(done, () => showCopyBox(text, title || 'Copy'));
    } else showCopyBox(text, title || 'Copy');
  }
  $('#btnCopy').onclick = () => copyText(R.code, 'Code copied: ' + R.code, 'Room code');
  $('#btnShare').onclick = () => {
    try { if (Bridge) { Bridge.share(inviteText()); return; } } catch (e) { /* ignore */ }
    const copyInvite = () => copyText(inviteText(), inviteLink() ? 'Invite link copied — paste it to your friends' : 'Invite copied', 'Invite');
    // phones/tablets: the system share sheet; desktops: copy the invite (with link) to paste anywhere
    const touch = window.matchMedia && window.matchMedia('(pointer: coarse)').matches;
    if (navigator.share && touch) navigator.share({ text: inviteText() }).catch((e) => { if (!e || e.name !== 'AbortError') copyInvite(); });
    else copyInvite();
  };
  $('#btnLobbyBack').onclick = () => confirmLeave();

  // ---------- game ----------
  const board = new Board($('#board'));
  board.onTap = (tok) => {
    const s = R.state;
    if (!s || !s.game || !isMyTurn(s.game) || R.moveSeq === s.seq) return;
    const go = (home) => {
      if (!R.state || R.state.seq !== s.seq || R.moveSeq === s.seq) return;   // the turn moved on meanwhile
      R.moveSeq = s.seq;
      board.highlight = [];
      send({ t: 'move', tok: tok, home: home });
    };
    const opts = L.options(s.game, tok);
    if (opts.length > 1) {
      // home path is open and this roll passes the entrance: the player decides
      const inPath = opts[0].path, left = L.FINISH - inPath[inPath.length - 1];
      modal('<h3>Enter your home path?</h3><p>' +
        (left === 0 ? 'Going in takes this token straight home.' : 'Going in puts this token ' + left + ' step' + (left === 1 ? '' : 's') + ' from home.') +
        ' Or keep going round the board for another lap (for example, to chase a capture).</p>',
        [{ label: '🏠 Enter home path', cls: 'primary', fn: () => go(true) }, { label: '🔄 Keep going round', fn: () => go(false) }], 'choice');
      return;
    }
    go(true);
  };
  function isMine(pl) { return R.mode === 'local' ? !pl.bot : pl.id === me.id; }
  function isMyTurn(g) {
    if (!g || g.over) return false;
    const pl = g.players[g.turn];
    return !pl.left && isMine(pl);
  }
  function viewColor(g) {
    if (R.mode === 'local') { const h = g.players.find((p) => !p.bot); return (h || g.players[0]).color; }
    const mine = g.players.find((p) => p.id === me.id);
    return mine ? mine.color : 3;
  }
  function layoutBoard() {
    // board = as large as fits between the two rows of player chips
    const stage = $('#stage');
    let used = 0;
    Array.prototype.forEach.call(stage.children, (el) => { if (el.id !== 'boardWrap') used += el.offsetHeight; });
    // leave room for the gaps and the board's 9px frame (drawn with box-shadow) on every side
    const availH = stage.clientHeight - used - 10 * 3 - 20 - 18;
    const px = Math.max(200, Math.floor(Math.min(stage.clientWidth - 20 - 18, availH)));
    if (px !== board.px) board.resize(px);
  }
  window.addEventListener('resize', () => { if (screen === 'game') layoutBoard(); });

  function diceHTML(v) {
    const on = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] }[v] || [];
    let h = '';
    for (let i = 0; i < 9; i++) h += '<i' + (on.indexOf(i) >= 0 ? ' class="on"' : '') + '></i>';
    return h;
  }

  function renderGame() {
    const s = R.state;
    if (!s || !s.game) return;
    const g = s.game;
    $('#gameTitle').textContent = R.mode === 'online' ? 'Room ' + R.code : 'Offline game';
    board.rot = (viewColor(g) + 1) % 4;
    board.setGame(g);
    const myTurn = isMyTurn(g);
    board.highlight = myTurn && g.rolled && R.moveSeq !== s.seq ? L.movable(g) : [];
    if (myTurn && !g.rolled && !R.prevMyTurn) { Sfx.turn(); if (R.mode === 'online') vibrate(60); }
    R.prevMyTurn = myTurn && !g.rolled;

    for (let v = 0; v < 4; v++) $('#slot' + v).innerHTML = '';
    g.players.forEach((p, seat) => {
      const v = board.viewCorner(p.color);
      const active = !g.over && g.turn === seat;
      const rank = g.ranks.indexOf(seat);
      const offline = R.mode === 'online' && !p.bot && !p.left && !isOnline(p.id);
      const base = rank >= 0 ? ordinal(rank + 1) + ' place' : p.left ? 'left (auto)' : p.bot ? 'Computer' : offline ? 'offline (auto)' :
        (R.mode === 'online' && p.id === me.id ? 'You' : '');
      // home-path lock progress: tokens brought out and whether they have captured yet
      let lock = '';
      if (rank < 0 && g.out) {
        const n = L.outCount(g, seat), k = L.kills(g, seat);
        lock = L.unlocked(g, seat) ? '<div class="lock open">🔓 home open</div>'
          : '<div class="lock' + (n === 4 ? ' ok' : '') + '">🔒 ' + n + '/4 out</div>' +
            '<div class="lock' + (k ? ' ok' : '') + '">' + (k ? '✓ captured' : '✗ no capture') + '</div>';
      }
      const canRoll = active && myTurn && !g.rolled && R.rollSeq !== s.seq;
      const timer = R.mode === 'online' && active && !p.bot && !p.left && !offline;
      $('#slot' + v).innerHTML =
        '<div class="chip' + (active ? ' active' : '') + (rank >= 0 ? ' done' : '') + '" style="--pc:' + COLORS[p.color].main + '">' +
        '<div class="av" data-vid="' + esc(p.id) + '">' + (rank >= 0 ? ['🥇', '🥈', '🥉', '4'][rank] : initial(p.name)) + '</div>' +
        '<div class="info"><div class="nm">' + esc(p.name) + '</div>' + (base ? '<div class="sub">' + esc(base) + '</div>' : '') + lock + '</div>' +
        '<div class="dice' + (canRoll ? ' can' : '') + '" data-seat="' + seat + '">' + diceHTML(g.last[seat] || 6) + '</div>' +
        (timer ? '<div class="timer"><i></i></div>' : '') + '</div>';
    });
    renderStatus();
    if (s.phase === 'over' && R.overShown !== g.ev.id) {
      R.overShown = g.ev.id;
      setTimeout(showResults, Math.max(0, R.busyUntil - Date.now()) + 300);
    }
  }

  function renderStatus() {
    const s = R.state;
    if (!s || !s.game) return;
    const g = s.game;
    let t = '';
    if (R.flash && Date.now() < R.flash.until) t = R.flash.text;
    else if (g.over) t = 'Game over';
    else {
      const pl = g.players[g.turn], mine = isMyTurn(g), local = R.mode === 'local';
      if (!g.rolled) t = mine ? (local ? pl.name + ': tap your dice to roll' : 'Your turn — tap your dice') : pl.name + ' is rolling…';
      else t = mine ? (local ? pl.name + ': tap a glowing token' : 'You rolled ' + g.dice + ' — tap a glowing token') : pl.name + ' rolled ' + g.dice;
    }
    $('#status').textContent = t;
  }

  document.addEventListener('click', (e) => {
    const d = e.target.closest('.dice.can');
    if (!d) return;
    const s = R.state, g = s && s.game;
    if (!g || !isMyTurn(g) || g.rolled || R.rollSeq === s.seq) return;
    R.rollSeq = s.seq;
    R.diceAnim = { seat: g.turn, until: Infinity, t0: Date.now() };
    d.classList.remove('can');
    Sfx.roll();
    send({ t: 'roll' });
  });

  function showResults() {
    const s = R.state;
    if (!s || s.phase !== 'over' || !s.game) return;
    const g = s.game;
    let html = '<h3>Game over</h3>';
    g.ranks.forEach((seat, i) => {
      const p = g.players[seat];
      html += '<div class="rank"><span class="medal">' + (['🥇', '🥈', '🥉'][i] || (i + 1)) + '</span>' +
        '<span class="av" style="--pc:' + COLORS[p.color].main + ';width:30px;height:30px;font-size:14px">' + initial(p.name) + '</span>' +
        '<span>' + esc(p.name) + (isMine(p) && R.mode === 'online' ? ' (you)' : '') + (p.left ? ' — left' : '') + '</span></div>';
    });
    const btns = [];
    if (R.mode === 'local') {
      btns.push({ label: 'Play again', cls: 'primary', fn: () => startLocal(offlineCfg) });
      btns.push({ label: 'Home', cls: 'ghost', fn: () => { endSession(false); show('home'); } });
    } else {
      if (amHost()) btns.push({ label: 'Play again', cls: 'primary', fn: () => send({ t: 'again' }) });
      else html += '<p style="margin-top:12px">The host can start another round.</p>';
      btns.push({ label: 'Leave room', cls: 'ghost', fn: leaveRoom });
    }
    modal(html, btns, 'results');
  }

  // ---------- leaving ----------
  function confirmLeave() {
    const inGame = R.state && R.state.phase === 'playing';
    modal('<h3>' + (R.mode === 'local' ? 'Quit this game?' : 'Leave the room?') + '</h3><p>' +
      (R.mode === 'local' ? 'Progress will be lost.' : inGame ? 'The computer will play your tokens for you. You can rejoin with the same code.' : 'You can join again with the same code.') + '</p>',
      [{ label: R.mode === 'local' ? 'Quit' : 'Leave', cls: 'danger', fn: leaveRoom }, { label: 'Stay', cls: 'ghost' }]);
  }
  function leaveRoom() {
    R.leaving = true;
    if (R.mode === 'online' && R.state && member(me.id)) {
      const others = R.state.members.filter((m) => !m.bot && !m.left && m.id !== me.id);
      if (!others.length && R.client) {
        R.client.publish(T(R.code, 'state'), '', { qos: 1, retain: true });   // last one out closes the room
      } else send({ t: 'leave' });
    }
    endSession(true);
    show('home');
  }
  $('#btnMenu').onclick = () => {
    const btns = [{ label: R.mode === 'local' ? 'Quit game' : 'Leave room', cls: 'danger', fn: confirmLeave }];
    if (R.mode === 'online') btns.unshift({ label: 'Copy room code', fn: () => $('#btnCopy').onclick() });
    btns.push({ label: 'Close', cls: 'ghost' });
    modal('<h3>' + esc(R.mode === 'online' ? 'Room ' + R.code : 'Offline game') + '</h3><p>Roll a 6 to bring a token out. 6, a capture or reaching home gives another roll. Three 6s in a row loses the turn. Stars and coloured start squares are safe.</p><p>🔒 Your home path opens only after all 4 of your tokens have been out of the yard at least once <b>and</b> you have captured at least one opponent token. Until then, tokens go round the board again. Your chip shows the progress, e.g. 🔒 3/4 out and ✗ no capture.</p><p>🏠 Once it is open, each time a token passes the entrance you choose: go into the home path, or keep going round.</p><p>🎲 The dice help everyone equally: 6s come up a bit more often while you have tokens waiting in the yard, and capturing rolls come up more often until you make your first capture.</p>', btns);
  };

  // Android back button
  window.appBack = function () {
    if (!$('#busy').classList.contains('hidden')) { $('#busyCancel').onclick(); return true; }
    if (!$('#modal').classList.contains('hidden')) { closeModal(); return true; }
    if (screen === 'join' || screen === 'offline') { show('home'); return true; }
    if (screen === 'lobby' || screen === 'game') { confirmLeave(); return true; }
    return false;
  };

  // ---------- voice ----------
  const ICONS = {
    mic: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3"/></svg>',
    micOff: '<svg viewBox="0 0 24 24"><rect x="9" y="3" width="6" height="11" rx="3"/><path d="M5 11a7 7 0 0 0 14 0M12 18v3M3 3l18 18"/></svg>',
    spk: '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M16.5 8.5a5 5 0 0 1 0 7M19 6a8.5 8.5 0 0 1 0 12"/></svg>',
    spkOff: '<svg viewBox="0 0 24 24"><path d="M4 9h4l5-4v14l-5-4H4z"/><path d="M17 9l5 6M22 9l-5 6"/></svg>',
    sfx: '<svg viewBox="0 0 24 24"><path d="M9 18V6l11-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/></svg>',
    sfxOff: '<svg viewBox="0 0 24 24"><path d="M9 18V6l11-2v12"/><circle cx="6" cy="18" r="3"/><circle cx="17" cy="16" r="3"/><path d="M3 3l18 18"/></svg>'
  };
  function renderVoiceButtons() {
    const online = R.mode === 'online' && Voice.supported;
    $$('.vmic').forEach((b) => {
      b.classList.toggle('hidden', !online);
      b.innerHTML = Voice.mic ? ICONS.mic : ICONS.micOff;
      b.classList.toggle('on', Voice.mic);
      b.classList.toggle('mic-off', !Voice.mic);
    });
    $$('.vspk').forEach((b) => {
      b.classList.toggle('hidden', !online);
      b.innerHTML = Voice.speaker ? ICONS.spk : ICONS.spkOff;
      b.classList.toggle('off', !Voice.speaker);
    });
    $('#btnSound').innerHTML = Sfx.on ? ICONS.sfx : ICONS.sfxOff;
    $('#btnSound').classList.toggle('off', !Sfx.on);
  }
  function onVoiceChange() {
    renderVoiceButtons();
    if (screen === 'lobby') renderLobby();
  }
  function updateVoicePeers() {
    R.lastVoicePeers = Date.now();
    if (R.mode !== 'online' || !R.state || !member(me.id) || !R.connected) return;
    const ids = R.state.members.filter((m) => !m.bot && !m.left && m.id !== me.id && isOnline(m.id)).map((m) => m.id);
    Voice.setPeers(ids);
  }
  $$('.vmic').forEach((b) => {
    b.onclick = () => {
      if (Voice.mic) { Voice.setMic(false); try { if (Bridge) Bridge.setCallAudio(false); } catch (e) { /* ignore */ } toast('Mic off'); return; }
      Voice.setMic(true).then(() => {
        try { if (Bridge) Bridge.setCallAudio(true); } catch (e) { /* ignore */ }
        toast('Mic on — friends can hear you');
      }, () => {
        alertModal('Microphone blocked', 'Allow microphone access for Ludo Online (phone Settings → Apps → Ludo Online → Permissions) to talk with friends.');
      });
    };
  });
  $$('.vspk').forEach((b) => {
    b.onclick = () => { Voice.setSpeaker(!Voice.speaker); toast(Voice.speaker ? 'Voice chat sound on' : 'Voice chat muted'); };
  });
  $('#btnSound').onclick = () => { Sfx.on = !Sfx.on; sset('sfx', Sfx.on); renderVoiceButtons(); };

  // ---------- frame loop ----------
  let lastLevels = 0;
  function frame() {
    const now = performance.now(), wall = Date.now();
    const s = R.state;
    if (screen === 'game' && s && s.game) {
      board.draw(now);
      const da = R.diceAnim;
      if (da) {
        const el = document.querySelector('.dice[data-seat="' + da.seat + '"]');
        if (wall < da.until) {
          if (el) { el.classList.add('rolling'); if (!da.tick || wall - da.tick > 70) { da.tick = wall; el.innerHTML = diceHTML(1 + Math.floor(Math.random() * 6)); } }
          if (da.until === Infinity && wall - da.t0 > 12000) { R.diceAnim = null; R.rollSeq = null; renderGame(); }
        } else {
          R.diceAnim = null;
          if (el) { el.classList.remove('rolling'); el.innerHTML = diceHTML(s.game.last[da.seat] || 6); }
          renderGame();
        }
      }
      const bar = document.querySelector('.chip.active .timer i');
      if (bar) bar.style.width = Math.max(0, 100 - ((wall - R.lastChange) / IDLE_MS) * 100) + '%';
    }
    if (R.mode === 'online' && wall - lastLevels > 120) {
      lastLevels = wall;
      Voice.tickLevels();
      $$('[data-vid]').forEach((el) => el.classList.toggle('talk', Voice.speaking(el.dataset.vid)));
    }
    requestAnimationFrame(frame);
  }

  setInterval(() => { hostTick(); clientTick(); }, 200);
  document.addEventListener('visibilitychange', () => { if (!document.hidden && R.mode === 'online') publishPresence(); });
  window.addEventListener('pageshow', () => { if (screen === 'game') layoutBoard(); });

  // debug hooks for testing in a browser
  window.__ludo = { get R() { return R; }, me: me, send: send, board: board, Voice: Voice, refresh: () => route() };

  // website: Esc works like the phone's back button; the app hides website-only bits
  if (Bridge) document.body.classList.add('in-app');
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape' && !Bridge) window.appBack(); });
  window.addEventListener('beforeunload', (e) => {
    if (R.mode === 'online' && R.state && R.state.phase === 'playing') { e.preventDefault(); e.returnValue = ''; }
  });

  $('#home').classList.add('on');
  refreshHome();
  if (invite && !me.name) setTimeout(() => nameInput.focus(), 300);
  renderVoiceButtons();
  updateConn();
  requestAnimationFrame(frame);
})();
