// Copy-button test: clipboard API blocked, clipboard allowed (checks the real clipboard), and both
// copy methods blocked (manual copy box). Serves docs/ locally, or pass the live site address.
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
let fails = 0;
const check = (ok, msg) => { console.log((ok ? 'PASS ' : 'FAIL ') + msg); if (!ok) fails++; };
server.listen(0, '127.0.0.1', async () => {
  const SITE = process.argv[2] || ('http://127.0.0.1:' + server.address().port + '/');
  const origin = SITE.replace(/\/[^/]*$/, '').replace(/(https?:\/\/[^/]+).*/, '$1');
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  const openRoom = async (ctx, as) => {
    const p = await ctx.newPage();
    await p.setViewport({ width: 800, height: 868 });
    await p.goto(SITE + '?as=' + as + Date.now());
    await p.type('#nameInput', 'Tester');
    await p.click('#btnCreate');
    await p.waitForFunction(() => __ludo.R.state && document.querySelector('#lobby.on'), { timeout: 30000 });
    return p;
  };
  const toastText = (p) => p.evaluate(() => document.querySelector('#toast').textContent);
  const modalOpen = (p) => p.evaluate(() => !document.querySelector('#modal').classList.contains('hidden'));
  try {
    // 1. Clipboard API blocked (like the app's built-in browser): copying must still work
    const c1 = await browser.createBrowserContext();
    await c1.overridePermissions(origin, []);
    const p1 = await openRoom(c1, 'a');
    const api = await p1.evaluate(async () => { try { await navigator.clipboard.writeText('x'); return 'allowed'; } catch (e) { return 'blocked'; } });
    const code1 = await p1.evaluate(() => __ludo.R.code);
    await p1.click('#btnCopy');
    await sleep(300);
    check(api === 'blocked' && (await toastText(p1)) === 'Code copied: ' + code1 && !(await modalOpen(p1)), 'clipboard API ' + api + ': Copy code still copies (' + await toastText(p1) + ')');

    // 2. Clipboard allowed: the code really lands on the clipboard; Invite copies the link
    const c2 = await browser.createBrowserContext();
    await c2.overridePermissions(origin, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
    const p2 = await openRoom(c2, 'b');
    const code2 = await p2.evaluate(() => __ludo.R.code);
    await p2.click('#btnCopy');
    await sleep(300);
    check((await p2.evaluate(() => navigator.clipboard.readText())) === code2, 'clipboard contains the room code ' + code2);
    await p2.click('#btnShare');
    await sleep(300);
    const inv = await p2.evaluate(() => navigator.clipboard.readText());
    check(inv.includes('?room=' + code2) && inv.includes(code2), 'Invite friends copies the invite with link');

    // 3. Both copy methods blocked: a box with the code, pre-selected, appears
    const c3 = await browser.createBrowserContext();
    await c3.overridePermissions(origin, []);
    const p3 = await openRoom(c3, 'c');
    const code3 = await p3.evaluate(() => __ludo.R.code);
    await p3.evaluate(() => { document.execCommand = () => false; });
    await p3.click('#btnCopy');
    await sleep(400);
    const box = await p3.evaluate(() => { const b = document.querySelector('#modalBody .copybox'); return b ? { value: b.value, selected: b.selectionEnd - b.selectionStart, title: document.querySelector('#modalBody h3').textContent } : null; });
    check(box && box.value === code3 && box.selected === code3.length, 'manual copy box shows the code, selected: ' + JSON.stringify(box));
    await p3.screenshot({ path: 'shots/copybox.png' });
    await p3.keyboard.press('Escape');
    await sleep(200);
    check(!(await modalOpen(p3)), 'copy box closes with Esc');
  } catch (e) { console.log('TEST ERROR', e.message); fails++; }
  finally { await browser.close(); server.close(); process.exitCode = fails ? 1 : 0; }
});
