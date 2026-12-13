// End-to-end test: two headless browsers play an online room through the real relay, with voice.
const puppeteer = require('puppeteer-core');
const path = require('path');
const URL = 'file:///' + path.resolve(__dirname, '../app/src/main/assets/www/index.html').replace(/\\/g, '/');
const SHOTS = path.join(__dirname, 'shots');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);

async function newPlayer(browser, as) {
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1, isMobile: true, hasTouch: false });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.goto(URL + '?as=' + as);
  page.errors = errors;
  return page;
}
const st = (p) => p.evaluate(() => { const R = __ludo.R; return { screen: document.querySelector('.screen.on').id, seq: R.state && R.state.seq, phase: R.state && R.state.phase, code: R.code, members: R.state ? R.state.members.map((m) => m.name) : [], connected: R.connected, ev: R.state && R.state.game ? R.state.game.ev.id : null }; });
async function waitFor(p, fn, arg, ms = 20000) { await p.waitForFunction(fn, { timeout: ms, polling: 200 }, arg); }

// play one action if it's this page's turn (real taps on dice and canvas)
async function act(p) {
  return p.evaluate(() => {
    const R = __ludo.R, s = R.state, g = s && s.game;
    if (!g || g.over || R.diceAnim) return null;
    const choice = document.querySelector('#modal:not(.hidden) #modalBtns .btn');
    if (choice && /home path/.test(document.querySelector('#modalBody').textContent)) { choice.click(); return 'choice'; }
    const dice = document.querySelector('.dice.can');
    if (dice) { dice.click(); return 'roll'; }
    const b = __ludo.board;
    if (b.anim || !b.highlight.length) return null;
    const d = b.drawn.find((t) => t.hi);
    if (!d) return null;
    // logical -> screen (rotate CCW b.rot times)
    let x = d.x, y = d.y;
    for (let i = 0; i < b.rot; i++) { const t = x; x = y; y = 15 - t; }
    const r = b.cv.getBoundingClientRect();
    return { x: r.left + (x / 15) * r.width, y: r.top + (y / 15) * r.height };
  }).then(async (a) => { if (a && a.x) { await p.mouse.click(a.x, a.y); return 'move'; } return a; });
}

(async () => {
  const browser = await puppeteer.launch({
    executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe',
    headless: true,
    args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--allow-file-access-from-files']
  });
  try {
    const A = await newPlayer(browser, 'A' + Date.now());
    const B = await newPlayer(browser, 'B' + Date.now());
    await A.screenshot({ path: SHOTS + '/01-home.png' });

    // A creates a room
    await A.type('#nameInput', 'Asha');
    await A.click('#btnCreate');
    await waitFor(A, () => __ludo.R.state && document.querySelector('#lobby.on'));
    const code = (await st(A)).code;
    log('room created', code);

    // B joins by code
    await B.type('#nameInput', 'Ben');
    await B.click('#btnJoin');
    await B.type('#codeInput', code.toLowerCase());
    await B.click('#btnJoinGo');
    const tj = Date.now();
    try { await waitFor(B, () => __ludo.R.state && __ludo.R.state.members.length === 2 && !__ludo.R.joining, null, 40000); }
    catch (e) { log('JOIN FAIL', await B.evaluate(() => JSON.stringify({ screen: document.querySelector('.screen.on').id, busy: document.querySelector('#busyText').textContent, modal: document.querySelector('#modalBody').textContent, joining: __ludo.R.joining, st: __ludo.R.state }))); throw e; }
    log('join took', Date.now() - tj, 'ms');
    await waitFor(A, () => __ludo.R.state.members.length === 2);
    log('B joined', await st(A), await st(B));

    // voice: both turn mics on, wait for a connected peer
    await A.click('#lobby .vmic');
    await B.click('#lobby .vmic');
    try {
      await waitFor(A, () => Object.values(__ludo.Voice.peers).some((p) => p.state === 'connected'), null, 25000);
      await waitFor(B, () => Object.values(__ludo.Voice.peers).some((p) => p.state === 'connected'), null, 10000);
      const vs = await B.evaluate(() => { const p = Object.values(__ludo.Voice.peers)[0]; return { state: p.state, mic: __ludo.Voice.mic, hasAudio: !!(p.audio && p.audio.srcObject), tracks: p.audio && p.audio.srcObject ? p.audio.srcObject.getAudioTracks().length : 0 }; });
      log('voice connected', vs);
      await sleep(1500);
      const lv = await B.evaluate(() => { __ludo.Voice.tickLevels(); return Object.values(__ludo.Voice.peers)[0].level; });
      log('B hears A, audio level', lv.toFixed(3));
    } catch (e) { log('VOICE FAIL', await A.evaluate(() => JSON.stringify(Object.values(__ludo.Voice.peers).map((p) => p.state)))); }

    // A adds a computer player and starts
    await A.click('[data-act="addbot"]');
    await waitFor(B, () => __ludo.R.state.members.length === 3);
    await A.screenshot({ path: SHOTS + '/02-lobby-host.png' });
    await B.screenshot({ path: SHOTS + '/03-lobby-guest.png' });
    await A.click('[data-act="start"]');
    await waitFor(B, () => __ludo.R.state.phase === 'playing');
    log('game started');

    // play for a while with real taps
    const t0 = Date.now(); let actions = 0, shot = false;
    while (Date.now() - t0 < 45000) {
      for (const p of [A, B]) { const r = await act(p); if (r) actions++; }
      if (!shot && actions > 6) { shot = true; await sleep(300); await A.screenshot({ path: SHOTS + '/04-game-A.png' }); await B.screenshot({ path: SHOTS + '/05-game-B.png' }); }
      await sleep(250);
      const [sa, sb] = await Promise.all([st(A), st(B)]);
      if (sa.phase === 'over') break;
    }
    await sleep(1500);
    const [sa, sb] = await Promise.all([st(A), st(B)]);
    log('after play: actions', actions, 'A', sa.seq, sa.ev, 'B', sb.seq, sb.ev, sa.seq === sb.seq ? 'IN SYNC' : 'OUT OF SYNC');
    const same = await Promise.all([A, B].map((p) => p.evaluate(() => JSON.stringify(__ludo.R.state.game.tokens))));
    log('token positions identical:', same[0] === same[1], same[0]);

    // host drops: B must take over and auto-play for A
    log('closing host A…');
    await A.close();
    const seqBefore = (await st(B)).seq;
    await waitFor(B, (sb) => __ludo.R.state.seq > sb + 3, seqBefore, 90000);
    const sb2 = await B.evaluate(() => ({ seq: __ludo.R.state.seq, iAmHost: __ludo.R.state.members.find((m) => !m.bot && !m.left && (m.id === __ludo.me.id)) && true }));
    log('B continued as host, seq', seqBefore, '->', sb2.seq);
    await B.screenshot({ path: SHOTS + '/06-after-host-left.png' });
    log('page errors A:', A.errors, 'B:', B.errors);
  } catch (e) {
    log('TEST ERROR', e.message);
    process.exitCode = 1;
  } finally {
    await browser.close();
  }
})();
