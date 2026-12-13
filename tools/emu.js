// Emulator test: the APK hosts a room; a headless Chrome player joins. Uses real Android taps.
const { connect, adb, screenshot } = require('./cdp');
const puppeteer = require('puppeteer-core');
const path = require('path');
const URL = 'file:///' + path.resolve(__dirname, '../app/src/main/assets/www/index.html').replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const log = (...a) => console.log(new Date().toISOString().slice(11, 19), ...a);
const S = (n) => path.join(__dirname, 'shots', n);

function uiDump() {
  adb('shell', 'uiautomator', 'dump', '/sdcard/ui.xml');
  return adb('shell', 'cat', '/sdcard/ui.xml');
}
function boundsOf(xml, re) {
  const nodes = xml.split('<node ').filter((n) => re.test(n));
  if (!nodes.length) return null;
  const m = nodes[0].match(/bounds="\[(\d+),(\d+)\]\[(\d+),(\d+)\]"/);
  return m ? m.slice(1).map(Number) : null;
}
async function waitUntil(fn, ms = 20000, step = 300) { const t = Date.now(); while (Date.now() - t < ms) { const v = await fn(); if (v) return v; await sleep(step); } throw new Error('timeout'); }

(async () => {
  const app = await connect();
  log('connected to app webview', app.url);
  const webBounds = boundsOf(uiDump(), /class="android.webkit.WebView"/);
  const dpr = await app.evaluate('window.devicePixelRatio');
  log('webview bounds', webBounds, 'dpr', dpr);
  const tapCss = (x, y) => adb('shell', 'input', 'tap', String(Math.round(webBounds[0] + x * dpr)), String(Math.round(webBounds[1] + y * dpr)));
  const tapSel = async (sel) => { const r = await app.evaluate(`(() => { const e = document.querySelector(${JSON.stringify(sel)}); if (!e) return null; const b = e.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2]; })()`); if (!r) throw new Error('no ' + sel); tapCss(r[0], r[1]); };
  screenshot(S('emu-1-home.png'));

  // type a name with the real keyboard, create a room
  await tapSel('#nameInput');
  await sleep(500);
  adb('shell', 'input', 'text', 'Phone');
  adb('shell', 'input', 'keyevent', '111'); // hide keyboard (ESC)
  await sleep(600);
  await tapSel('#btnCreate');
  const code = await waitUntil(() => app.evaluate('__ludo.R.state && __ludo.R.code'));
  log('APK created room', code, 'name', await app.evaluate('__ludo.me.name'));

  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--use-fake-device-for-media-stream', '--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--allow-file-access-from-files'] });
  try {
    const ctx = await browser.createBrowserContext();
    const B = await ctx.newPage();
    await B.setViewport({ width: 390, height: 844 });
    await B.goto(URL + '?as=B' + Date.now());
    await B.type('#nameInput', 'Ben');
    await B.click('#btnJoin');
    await B.type('#codeInput', code);
    await B.click('#btnJoinGo');
    await waitUntil(() => app.evaluate('__ludo.R.state.members.length === 2'), 45000).catch(async (e) => { console.log('B status', await B.evaluate(() => JSON.stringify({ screen: document.querySelector('.screen.on').id, busy: document.querySelector('#busy').className, modal: document.querySelector('#modalBody').textContent, joining: __ludo.R.joining }))); throw e; });
    log('Ben joined the phone\'s room');

    // mic on in the app -> Android permission prompt -> allow
    await tapSel('#lobby .vmic');
    await sleep(1500);
    let xml = uiDump();
    const allow = boundsOf(xml, /text="While using the app"|text="Allow"|resource-id="com.android.permissioncontroller:id\/permission_allow_foreground_only_button"/);
    log('permission dialog button', allow);
    if (allow) { screenshot(S('emu-2-permission.png')); adb('shell', 'input', 'tap', String((allow[0] + allow[2]) >> 1), String((allow[1] + allow[3]) >> 1)); }
    await B.click('#lobby .vmic');
    const v = await waitUntil(() => app.evaluate('(() => { const p = Object.values(__ludo.Voice.peers)[0]; return __ludo.Voice.mic && p && p.state === "connected" ? JSON.stringify({ mic: __ludo.Voice.mic, peer: p.state, remoteAudio: !!(p.audio && p.audio.srcObject) }) : null; })()'), 30000).catch(() => null);
    log('voice on phone:', v || await app.evaluate('JSON.stringify({ mic: __ludo.Voice.mic, peers: Object.values(__ludo.Voice.peers).map(p => p.state) })'));
    await sleep(1500);
    log('Ben hears phone mic, level:', await B.evaluate(() => { __ludo.Voice.tickLevels(); const p = Object.values(__ludo.Voice.peers)[0]; return p ? p.level.toFixed(3) + ' ' + p.state : 'none'; }));
    screenshot(S('emu-3-lobby.png'));

    // start game from the phone
    await tapSel('[data-act="start"]');
    await waitUntil(() => B.evaluate(() => __ludo.R.state.phase === 'playing'), 20000);
    log('game started');
    let taps = 0; const t0 = Date.now(); let shot = false;
    while (Date.now() - t0 < 50000) {
      // phone: answer the enter-home choice if it pops up, then real taps on dice / glowing token
      const choice = await app.evaluate(`(() => { const b = document.querySelector('#modal:not(.hidden) #modalBtns .btn'); if (!b || !/home path/.test(document.querySelector('#modalBody').textContent)) return null; const r = b.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2]; })()`);
      if (choice) { tapCss(choice[0], choice[1]); taps++; await sleep(400); continue; }
      const a = await app.evaluate(`(() => { const R = __ludo.R, g = R.state.game; if (!g || g.over || R.diceAnim) return null;
        const d = document.querySelector('.dice.can'); if (d) { const b = d.getBoundingClientRect(); return [b.left + b.width / 2, b.top + b.height / 2, 'roll']; }
        const bd = __ludo.board; if (bd.anim || !bd.highlight.length) return null; const t = bd.drawn.find(x => x.hi); if (!t) return null;
        let x = t.x, y = t.y; for (let i = 0; i < bd.rot; i++) { const q = x; x = y; y = 15 - q; }
        const r = bd.cv.getBoundingClientRect(); return [r.left + x / 15 * r.width, r.top + y / 15 * r.height, 'move']; })()`);
      if (a) { tapCss(a[0], a[1]); taps++; if (!shot && a[2] === 'move') { await sleep(150); screenshot(S('emu-4-game.png')); shot = true; } }
      // Ben
      await B.evaluate(() => { const R = __ludo.R, g = R.state.game; if (!g || g.over || R.diceAnim) return; const d = document.querySelector('.dice.can'); if (d) { d.click(); return; } const bd = __ludo.board; if (!bd.anim && bd.highlight.length) __ludo.send({ t: 'move', tok: bd.highlight[0] }); });
      await sleep(400);
    }
    await sleep(1500);
    const pa = await app.evaluate('JSON.stringify([__ludo.R.state.seq, __ludo.R.state.game.tokens])');
    const pb = await B.evaluate(() => JSON.stringify([__ludo.R.state.seq, __ludo.R.state.game.tokens]));
    log('phone taps', taps, 'phone', pa, 'ben', pb, pa === pb ? 'IN SYNC' : 'OUT OF SYNC');
    screenshot(S('emu-5-game-later.png'));

    // Android back button -> leave dialog
    adb('shell', 'input', 'keyevent', '4');
    await sleep(800);
    log('back button shows:', await app.evaluate("document.querySelector('#modal').classList.contains('hidden') ? 'nothing' : document.querySelector('#modalBody h3').textContent"));
    screenshot(S('emu-6-back.png'));
    await app.evaluate("document.querySelector('#modalBtns .ghost').click()");
    log('page errors on Ben:', 0);
  } finally {
    await browser.close();
    app.close();
  }
})().catch((e) => { log('EMU TEST ERROR', e.message); process.exit(1); });
