/* Voice chat: a WebRTC audio connection to every other player in the room.
 * Signalling (offer/answer/ICE) travels over the game relay; the audio itself
 * goes phone-to-phone, encrypted by WebRTC (DTLS-SRTP).
 *
 * Every pair always has one audio transceiver. Turning the mic on just puts the
 * microphone track on it (no renegotiation); turning it off removes it again.
 */
(function (root) {
  'use strict';

  var cfg = root.LUDO_CONFIG || {};
  var ICE = cfg.iceServers || [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun1.l.google.com:19302'] }];

  var V = {
    myId: null,
    send: null,          // function(toId, msg)
    onChange: null,      // UI refresh
    peers: {},           // id -> {pc, sid, offerer, state, audio, queue, started, analyser, level}
    mic: false,
    speaker: true,
    track: null,
    supported: !!(root.RTCPeerConnection && navigator.mediaDevices && navigator.mediaDevices.getUserMedia),
    actx: null,
    myLevel: 0,
    myAnalyser: null
  };

  function rid() { return Math.random().toString(36).slice(2, 10); }
  function changed() { if (V.onChange) V.onChange(); }

  V.init = function (opts) {
    V.myId = opts.myId;
    V.send = opts.send;
    V.onChange = opts.onChange;
  };

  function audioCtx() {
    if (!V.actx) {
      var AC = root.AudioContext || root.webkitAudioContext;
      if (AC) V.actx = new AC();
    }
    if (V.actx && V.actx.state === 'suspended') V.actx.resume();
    return V.actx;
  }

  function analyse(stream) {
    var ac = audioCtx();
    if (!ac) return null;
    try {
      var src = ac.createMediaStreamSource(stream);
      var an = ac.createAnalyser();
      an.fftSize = 512;
      src.connect(an);
      return { an: an, buf: new Uint8Array(an.fftSize), src: src };
    } catch (e) { return null; }
  }

  function levelOf(a) {
    if (!a) return 0;
    a.an.getByteTimeDomainData(a.buf);
    var sum = 0;
    for (var i = 0; i < a.buf.length; i++) { var v = (a.buf[i] - 128) / 128; sum += v * v; }
    return Math.sqrt(sum / a.buf.length);
  }

  /** Who is talking right now (used to light up player chips). */
  V.speaking = function (id) {
    if (id === V.myId) return V.mic && V.myLevel > 0.04;
    var p = V.peers[id];
    return !!(p && p.level > 0.04 && V.speaker);
  };
  V.tickLevels = function () {
    V.myLevel = V.mic ? levelOf(V.myAnalyser) : 0;
    Object.keys(V.peers).forEach(function (id) { var p = V.peers[id]; p.level = levelOf(p.analyser); });
  };

  function closePeer(id) {
    var p = V.peers[id];
    if (!p) return;
    try { p.pc.close(); } catch (e) { /* ignore */ }
    if (p.audio) { p.audio.srcObject = null; p.audio.remove(); }
    delete V.peers[id];
  }

  function makePeer(id, offerer, sid) {
    closePeer(id);
    var pc = new RTCPeerConnection({ iceServers: ICE });
    var p = { pc: pc, sid: sid, offerer: offerer, state: 'connecting', queue: [], started: Date.now(), audio: null, analyser: null, level: 0 };
    V.peers[id] = p;
    pc.onicecandidate = function (e) {
      if (e.candidate && V.peers[id] === p) V.send(id, { k: 'ice', sid: sid, c: e.candidate.toJSON ? e.candidate.toJSON() : e.candidate });
    };
    pc.onconnectionstatechange = function () {
      var s = pc.connectionState;
      p.state = s === 'connected' ? 'connected' : (s === 'failed' || s === 'closed') ? 'failed' : (s === 'disconnected' ? 'connecting' : p.state);
      if (s === 'connected') p.everConnected = true;
      changed();
    };
    pc.ontrack = function (e) {
      var stream = (e.streams && e.streams[0]) || new MediaStream([e.track]);
      if (!p.audio) {
        p.audio = document.createElement('audio');
        p.audio.autoplay = true;
        p.audio.setAttribute('playsinline', '');
        p.audio.style.display = 'none';
        document.body.appendChild(p.audio);
      }
      p.audio.srcObject = stream;
      p.audio.muted = !V.speaker;
      var pr = p.audio.play(); if (pr && pr.catch) pr.catch(function () {});
      p.analyser = analyse(stream);
    };
    return p;
  }

  function attachMic(p) {
    var tr = p.pc.getTransceivers()[0];
    if (!tr) return;
    try { tr.direction = 'sendrecv'; } catch (e) { /* ignore */ }
    tr.sender.replaceTrack(V.mic ? V.track : null).catch(function () {});
  }

  function startOffer(id) {
    var sid = rid();
    var p = makePeer(id, true, sid);
    p.pc.addTransceiver('audio', { direction: 'sendrecv' });
    attachMic(p);
    p.pc.createOffer().then(function (o) { return p.pc.setLocalDescription(o); }).then(function () {
      if (V.peers[id] === p) V.send(id, { k: 'offer', sid: sid, sdp: p.pc.localDescription.sdp });
    }).catch(function () { p.state = 'failed'; changed(); });
  }

  function flush(p) {
    var q = p.queue; p.queue = [];
    q.forEach(function (c) { p.pc.addIceCandidate(c).catch(function () {}); });
  }

  /** Signal message from another player. */
  V.handle = function (from, m) {
    if (!V.supported || !m || from === V.myId) return;
    var p = V.peers[from];
    if (m.k === 'offer') {
      p = makePeer(from, false, m.sid);
      p.pc.setRemoteDescription({ type: 'offer', sdp: m.sdp }).then(function () {
        attachMic(p);
        flush(p);
        return p.pc.createAnswer();
      }).then(function (a) { return p.pc.setLocalDescription(a); }).then(function () {
        if (V.peers[from] === p) V.send(from, { k: 'answer', sid: m.sid, sdp: p.pc.localDescription.sdp });
      }).catch(function () { p.state = 'failed'; changed(); });
    } else if (m.k === 'answer') {
      if (!p || p.sid !== m.sid || !p.offerer) return;
      p.pc.setRemoteDescription({ type: 'answer', sdp: m.sdp }).then(function () { flush(p); }).catch(function () {});
    } else if (m.k === 'ice') {
      if (!p || p.sid !== m.sid) return;
      if (p.pc.remoteDescription) p.pc.addIceCandidate(m.c).catch(function () {});
      else p.queue.push(m.c);
    } else if (m.k === 'hello') {
      // the other side (re)joined: if I'm the offerer, start fresh (unless an offer just went out)
      if (V.myId < from && (!p || p.state === 'failed' || Date.now() - p.started > 4000)) startOffer(from);
    }
  };

  /** Keep one connection per other online player; ids = everyone who should be in the call. */
  V.setPeers = function (ids) {
    if (!V.supported || !V.myId) return;
    Object.keys(V.peers).forEach(function (id) { if (ids.indexOf(id) < 0) closePeer(id); });
    var now = Date.now();
    ids.forEach(function (id) {
      if (id === V.myId) return;
      var p = V.peers[id];
      var stale = p && p.state !== 'connected' && now - p.started > 15000;
      if (V.myId < id) {
        if (!p || stale || p.state === 'failed') startOffer(id);
      } else if (!p || stale) {
        // ask the offerer side to (re)start
        if (!p || now - (p.helloAt || 0) > 15000) {
          if (!p) { V.peers[id] = { pc: { close: function () {} }, sid: null, state: 'connecting', queue: [], started: now, helloAt: now }; }
          else { p.helloAt = now; p.started = now; }
          V.send(id, { k: 'hello' });
        }
      }
    });
    changed();
  };

  V.setMic = function (on) {
    if (!V.supported) return Promise.reject(new Error('unsupported'));
    if (!on) {
      V.mic = false;
      if (V.track) { V.track.stop(); V.track = null; }
      V.myAnalyser = null;
      Object.keys(V.peers).forEach(function (id) { if (V.peers[id].pc.getTransceivers) attachMic(V.peers[id]); });
      changed();
      return Promise.resolve(false);
    }
    audioCtx();
    return navigator.mediaDevices.getUserMedia({
      audio: { echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    }).then(function (stream) {
      V.track = stream.getAudioTracks()[0];
      V.mic = true;
      V.myAnalyser = analyse(stream);
      Object.keys(V.peers).forEach(function (id) { if (V.peers[id].pc.getTransceivers) attachMic(V.peers[id]); });
      changed();
      return true;
    });
  };

  V.setSpeaker = function (on) {
    V.speaker = on;
    audioCtx();
    Object.keys(V.peers).forEach(function (id) { var a = V.peers[id].audio; if (a) { a.muted = !on; if (on) { var pr = a.play(); if (pr && pr.catch) pr.catch(function () {}); } } });
    changed();
  };

  V.peerState = function (id) { var p = V.peers[id]; return p ? p.state : null; };

  V.closeAll = function () {
    Object.keys(V.peers).forEach(closePeer);
    if (V.track) { V.track.stop(); V.track = null; }
    V.mic = false;
    V.myAnalyser = null;
    changed();
  };

  root.Voice = V;
})(window);
