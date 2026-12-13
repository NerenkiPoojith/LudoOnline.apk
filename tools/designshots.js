// Screenshots of each screen (phone 390x844 and desktop 1366x768) for design review, served over HTTP.
const http = require('http'), fs = require('fs'), path = require('path'), puppeteer = require('puppeteer-core');
const ROOT = path.resolve(__dirname, '../docs');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(req.url.split('?')[0]); if (p.endsWith('/')) p += 'index.html';
  const f = path.join(ROOT, p);
  if (!f.startsWith(ROOT) || !fs.existsSync(f)) { res.writeHead(404); res.end(); return; }
  const t = { '.html': 'text/html', '.js': 'application/javascript', '.css': 'text/css', '.png': 'image/png', '.woff2': 'font/woff2' }[path.extname(f)] || 'application/octet-stream';
  res.writeHead(200, { 'Content-Type': t }); fs.createReadStream(f).pipe(res);
});
server.listen(0, '127.0.0.1', async () => {
  const SITE = 'http://127.0.0.1:' + server.address().port + '/';
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    for (const [tag, vp] of [['phone', { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }], ['desk', { width: 1366, height: 768 }]]) {
      const ctx = await browser.createBrowserContext();
      const p = await ctx.newPage();
      await p.setViewport(vp);
      await p.goto(SITE);
      await p.type('#nameInput', 'Asha');
      await sleep(300);
      await p.screenshot({ path: `shots/d-${tag}-1-home.png` });
      await p.click('#btnCreate');
      await p.waitForFunction(() => __ludo.R.state && document.querySelector('#lobby.on'), { timeout: 30000 });
      await p.click('[data-act="addbot"]'); await sleep(400);
      await p.click('[data-act="addbot"]'); await sleep(600);
      await p.screenshot({ path: `shots/d-${tag}-2-lobby.png` });
      await p.click('[data-act="start"]');
      await sleep(1200);
      await p.evaluate(() => { const R = __ludo.R, g = R.state.game; g.tokens[0] = [12, 30, -1, -1]; g.out[0] = [true, true, false, false]; g.tokens[1] = [5, -1, -1, -1]; g.out[1] = [true, false, false, false]; g.kills[1] = 1; g.tokens[2] = [40, 20, 3, -1]; g.out[2] = [true, true, true, true]; g.kills[2] = 1; R.state.seq++; R.busyUntil = Date.now() + 60000; __ludo.refresh(); });
      await sleep(600);
      await p.screenshot({ path: `shots/d-${tag}-3-game.png` });
      await p.click('#btnMenu'); await sleep(400);
      await p.screenshot({ path: `shots/d-${tag}-4-menu.png` });
      console.log(tag, 'board', await p.evaluate(() => __ludo.board.px), 'cut-off lock lines:', await p.evaluate(() => [...document.querySelectorAll('.chip .lock, .chip .nm')].filter((e) => e.scrollWidth > e.clientWidth + 1).map((e) => e.textContent)));
      await ctx.close();
    }
  } finally { await browser.close(); server.close(); }
});
