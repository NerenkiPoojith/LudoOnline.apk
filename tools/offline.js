// Offline mode + results screen check (headless), plus small-phone layout screenshots.
const puppeteer = require('puppeteer-core');
const path = require('path');
const URL = 'file:///' + path.resolve(__dirname, '../app/src/main/assets/www/index.html').replace(/\\/g, '/');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const modalOpen = () => !document.querySelector('#modal').classList.contains('hidden');

(async () => {
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true, args: ['--allow-file-access-from-files'] });
  const errs = [];
  try {
    const p = await browser.newPage();
    p.on('pageerror', (e) => errs.push(e.message));
    await p.setViewport({ width: 412, height: 915 });
    await p.goto(URL + '?as=off' + Date.now());
    await p.type('#nameInput', 'Asha');
    await p.click('#btnOffline');
    await p.screenshot({ path: 'shots/07-offline-setup.png' });
    await p.click('#btnOfflineStart');
    await sleep(800);
    await p.screenshot({ path: 'shots/07b-offline-game.png' });
    // fast-forward: the computer is one step from winning
    await p.evaluate(() => { const g = __ludo.R.state.game; g.tokens[1] = [57, 57, 57, 56]; g.out[1] = [true, true, true, true]; g.kills[1] = 1; g.tokens[0] = [10, 20, -1, -1]; g.out[0] = [true, true, false, false]; });
    let acts = 0;
    for (let i = 0; i < 150 && !(await p.evaluate(modalOpen)); i++) {
      acts += await p.evaluate(() => {
        const R = __ludo.R, g = R.state.game;
        if (g.over || R.diceAnim) return 0;
        const d = document.querySelector('.dice.can');
        if (d) { d.click(); return 1; }
        const b = __ludo.board;
        if (!b.anim && b.highlight.length) { __ludo.send({ t: 'move', tok: b.highlight[0] }); return 1; }
        return 0;
      });
      await sleep(400);
    }
    const res = await p.evaluate(() => ({ modal: document.querySelector('#modalBody').innerText, phase: __ludo.R.state.phase, ranks: __ludo.R.state.game.ranks }));
    console.log('results modal:', JSON.stringify(res), 'human actions', acts);
    await p.screenshot({ path: 'shots/08-results.png' });
    await p.evaluate(() => document.querySelector('#modalBtns .primary').click());
    await sleep(600);
    console.log('play again ->', await p.evaluate(() => JSON.stringify({ screen: document.querySelector('.screen.on').id, over: __ludo.R.state.game.over, ev: __ludo.R.state.game.ev.id })));
    console.log('board px on 412x915:', await p.evaluate(() => __ludo.board.px));
    await p.setViewport({ width: 360, height: 640 });
    await sleep(500);
    await p.screenshot({ path: 'shots/09-small-phone.png' });
    console.log('board px on 360x640:', await p.evaluate(() => __ludo.board.px), 'errors:', errs);
  } finally {
    await browser.close();
  }
})();
