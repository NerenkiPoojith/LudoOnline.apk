// Website test: serves docs/ over HTTP, then a desktop player creates a room, copies the invite
// link, and a phone-sized player opens that link and joins. Also checks layout, download, manifest, Esc.
const http = require('http');
const fs = require('fs');
const path = require('path');
const puppeteer = require('puppeteer-core');
const ROOT = path.resolve(__dirname, '../docs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const TYPES = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.webmanifest': 'application/manifest+json', '.apk': 'application/vnd.android.package-archive' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]);
  if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f) || fs.statSync(f).isDirectory()) { res.writeHead(404); res.end('not found'); return; }
  res.writeHead(200, { 'Content-Type': TYPES[path.extname(f)] || 'application/octet-stream', 'Content-Length': fs.statSync(f).size });
  if (req.method === 'HEAD') res.end(); else fs.createReadStream(f).pipe(res);
});

let fails = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fails++; };

// node webtest.js [https://site/]  - test the published site instead of a local copy of docs/
const LIVE = process.argv[2];
server.listen(0, '127.0.0.1', async () => {
  const SITE = LIVE || ('http://127.0.0.1:' + server.address().port + '/');
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream'] });
  try {
    // --- desktop host ---
    const ctxA = await browser.createBrowserContext();
    await ctxA.overridePermissions(SITE.slice(0, -1), ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
    const A = await ctxA.newPage();
    const errs = [];
    A.on('pageerror', (e) => errs.push('A: ' + e.message));
    await A.setViewport({ width: 1366, height: 768 });
    await A.goto(SITE);
    check(await A.evaluate(() => getComputedStyle(document.querySelector('#getApp')).display !== 'none'), '"Get the Android app" link shown on the website');
    const apk = await A.evaluate(async () => { const r = await fetch('download/LudoOnline.apk', { method: 'HEAD' }); return [r.status, +r.headers.get('content-length')]; });
    check(apk[0] === 200 && apk[1] > 500000, 'APK download available (' + apk[1] + ' bytes)');
    const man = await A.evaluate(async () => (await (await fetch('manifest.webmanifest')).json()).name);
    check(man === 'Ludo Online', 'web app manifest loads');
    await A.screenshot({ path: 'shots/web-1-home-desktop.png' });
    await A.type('#nameInput', 'Asha');
    await A.click('#btnCreate');
    await A.waitForFunction(() => __ludo.R.state && document.querySelector('#lobby.on'), { timeout: 30000 });
    const code = await A.evaluate(() => __ludo.R.code);
    await A.click('#btnShare');
    await sleep(500);
    const clip = await A.evaluate(() => navigator.clipboard.readText());
    const link = (clip.match(/https?:\/\/\S+/) || [''])[0];
    check(link === SITE + '?room=' + code, 'invite copied with link: ' + link);
    await A.screenshot({ path: 'shots/web-2-lobby-desktop.png' });

    // --- phone guest opens the invite link ---
    const ctxB = await browser.createBrowserContext();
    const B = await ctxB.newPage();
    B.on('pageerror', (e) => errs.push('B: ' + e.message));
    await B.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await B.goto(link);
    const home = await B.evaluate(() => ({ btn: document.querySelector('#btnInvite').textContent, visible: !document.querySelector('#btnInvite').classList.contains('hidden'), hint: document.querySelector('#inviteHint').textContent }));
    check(home.visible && home.btn === 'Join room ' + code, 'invite link shows: ' + home.btn + ' / ' + home.hint);
    await B.screenshot({ path: 'shots/web-3-invite-phone.png' });
    await B.type('#nameInput', 'Ben');
    await B.keyboard.press('Enter');
    await B.waitForFunction(() => __ludo.R.state && __ludo.R.state.members.length === 2 && !__ludo.R.joining, { timeout: 40000 });
    check(true, 'phone player joined from the link');
    check(await B.evaluate(() => !location.search.includes('room=')), 'room code removed from the address after joining');

    // --- play a bit ---
    await A.click('[data-act="addbot"]');
    await B.waitForFunction(() => __ludo.R.state.members.length === 3, { timeout: 15000 });
    await A.click('[data-act="start"]');
    await B.waitForFunction(() => __ludo.R.state.phase === 'playing', { timeout: 15000 });
    const play = (p) => p.evaluate(() => {
      const R = __ludo.R, g = R.state.game;
      if (!g || g.over || R.diceAnim) return 0;
      const c = document.querySelector('#modal:not(.hidden) #modalBtns .btn');
      if (c && /home path/.test(document.querySelector('#modalBody').textContent)) { c.click(); return 1; }
      const d = document.querySelector('.dice.can');
      if (d) { d.click(); return 1; }
      const b = __ludo.board;
      if (!b.anim && b.highlight.length) { __ludo.send({ t: 'move', tok: b.highlight[0] }); return 1; }
      return 0;
    });
    let acts = 0; const t0 = Date.now(); let shot = false;
    while (Date.now() - t0 < 30000) {
      acts += await play(A) + await play(B);
      if (!shot && acts >= 6) { shot = true; await sleep(300); await A.screenshot({ path: 'shots/web-4-game-desktop.png' }); await B.screenshot({ path: 'shots/web-5-game-phone.png' }); }
      await sleep(300);
    }
    await sleep(1500);
    const [sa, sb] = await Promise.all([A, B].map((p) => p.evaluate(() => JSON.stringify([__ludo.R.state.seq, __ludo.R.state.game.tokens]))));
    check(sa === sb, 'desktop and phone in sync after ' + acts + ' actions');
    const boardPx = await A.evaluate(() => __ludo.board.px);
    check(boardPx >= 450, 'desktop board size ' + boardPx + 'px');

    // --- Esc closes the menu on the website ---
    await A.click('#btnMenu');
    await sleep(200);
    await A.keyboard.press('Escape');
    await sleep(200);
    check(await A.evaluate(() => document.querySelector('#modal').classList.contains('hidden')), 'Esc closes the menu');
    check(errs.length === 0, 'no page errors ' + JSON.stringify(errs));
  } catch (e) {
    console.log('TEST ERROR', e.message); fails++;
  } finally {
    await browser.close();
    server.close();
    process.exitCode = fails ? 1 : 0;
  }
});
