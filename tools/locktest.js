// Home-path rules in the real game screen (offline mode, scripted positions, real taps on the board):
// lock (4 out + capture), forced lap, the enter / go-round choice, and a capture opening the path.
const puppeteer = require('puppeteer-core');
const path = require('path');
const URL = 'file:///' + path.resolve(__dirname, '../app/src/main/assets/www/index.html').replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--allow-file-access-from-files'] });
  const errs = [];
  let fails = 0;
  const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fails++; };
  try {
    const p = await browser.newPage();
    p.on('pageerror', (e) => errs.push(e.message));
    await p.setViewport({ width: 412, height: 915, deviceScaleFactor: 2 });
    await p.goto(URL + '?as=lock' + Date.now());
    await p.type('#nameInput', 'Asha');
    await p.click('#btnOffline');
    await p.click('#btnOfflineStart');
    await sleep(1500);

    // Put Asha (red, seat 0) in a position and give her a roll; the computer (yellow) waits.
    const setup = (o) => p.evaluate((o) => {
      const R = __ludo.R, s = R.state, g = s.game;
      g.tokens[0] = o.red; g.out[0] = o.out; g.kills[0] = o.kills;
      g.tokens[1] = o.yellow || [10, -1, -1, -1]; g.out[1] = [true, false, false, false]; g.kills[1] = 0;
      g.turn = 0; g.dice = o.dice; g.rolled = true; g.last[0] = o.dice; g.over = false;
      s.seq += 1; R.busyUntil = Date.now() + 60000; R.moveSeq = null;
      __ludo.board.anim = null;
      __ludo.refresh();
    }, o);
    // Tap Asha's token tok on the canvas, like a finger would.
    const tapToken = async (tok) => {
      await sleep(250);
      const xy = await p.evaluate((tok) => {
        const b = __ludo.board, d = b.drawn.find((t) => t.seat === 0 && t.tok === tok);
        let x = d.x, y = d.y;
        for (let i = 0; i < b.rot; i++) { const q = x; x = y; y = 15 - q; }
        const r = b.cv.getBoundingClientRect();
        return [r.left + x / 15 * r.width, r.top + y / 15 * r.height];
      }, tok);
      await p.mouse.click(xy[0], xy[1]);
      await sleep(300);
    };
    const state = () => p.evaluate(() => ({
      red: __ludo.R.state.game.tokens[0].slice(), ev: __ludo.R.state.game.ev,
      modal: document.querySelector('#modal').classList.contains('hidden') ? null : document.querySelector('#modalBody').innerText,
      toast: document.querySelector('#toast').textContent,
      chip: [...document.querySelectorAll('#slot3 .lock')].map((e) => e.textContent).join(' | ')
    }));

    // 1. Locked: 1 of 4 out, no capture -> no choice, token laps round to its start square
    await setup({ red: [48, -1, -1, -1], out: [true, false, false, false], kills: 0, dice: 4 });
    let st = await state();
    check(st.chip === '🔒 1/4 out | ✗ no capture', 'chip shows lock progress: ' + st.chip);
    await tapToken(0);
    st = await state();
    check(!st.modal && st.red[0] === 0 && st.ev.forced, 'locked: 48+4 laps to 0, no choice offered');
    await sleep(900);
    st = await state();
    check(/bring out 3 more tokens and capture/.test(st.toast), 'locked toast: ' + st.toast);
    await p.screenshot({ path: 'shots/10-locked.png' });

    // 2. All 4 out but no capture yet -> still locked
    await setup({ red: [48, 20, 30, -1], out: [true, true, true, true], kills: 0, dice: 4 });
    await tapToken(0);
    await sleep(1100);
    st = await state();
    check(st.red[0] === 0 && /first capture an opponent token/.test(st.toast), 'all out, no capture: still laps (' + st.toast + ')');

    // 3. Open (all out + capture): tapping asks; choose "Keep going round"
    await setup({ red: [48, 20, 30, -1], out: [true, true, true, true], kills: 1, dice: 4 });
    await tapToken(0);
    st = await state();
    check(st.modal && /Enter your home path\?/.test(st.modal), 'open: choice pop-up appears');
    await p.screenshot({ path: 'shots/11-choice.png' });
    await p.evaluate(() => [...document.querySelectorAll('#modalBtns .btn')].find((b) => /going round/.test(b.textContent)).click());
    await sleep(100);
    st = await state();
    check(st.red[0] === 0 && st.ev.lapped && !st.ev.forced, 'chose "Keep going round": 48+4 -> 0');

    // 4. Open again: choose "Enter home path"
    await setup({ red: [48, 20, 30, -1], out: [true, true, true, true], kills: 1, dice: 4 });
    await tapToken(0);
    await p.evaluate(() => [...document.querySelectorAll('#modalBtns .btn')].find((b) => /Enter home/.test(b.textContent)).click());
    await sleep(1100);
    st = await state();
    check(st.red[0] === 53, 'chose "Enter home path": 48+4 -> 53 (home path)');
    await p.screenshot({ path: 'shots/12-entered.png' });

    // 5. First capture opens the path (all 4 have been out). Yellow token on red's square 7 (not safe).
    await setup({ red: [5, 20, 30, 40], out: [true, true, true, true], kills: 0, dice: 2, yellow: [(7 - 26 + 52) % 52, -1, -1, -1] });
    await tapToken(0);
    await sleep(1600);
    st = await state();
    check(st.ev.type === 'move' ? st.ev.opened : true, 'capture event opened the path');
    check(/home path is open/.test(st.toast) || /captured/.test(st.toast), 'toast: ' + st.toast);
    check(await p.evaluate(() => Ludo.unlocked(__ludo.R.state.game, 0)), 'Asha unlocked after capture');
    await p.screenshot({ path: 'shots/13-opened.png' });
    check(errs.length === 0, 'no page errors ' + JSON.stringify(errs));
  } finally { await browser.close(); }
  process.exitCode = fails ? 1 : 0;
})();
