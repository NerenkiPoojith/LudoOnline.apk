// Tiny CDP helper for the app's WebView on the emulator (debug build).
const { execFileSync } = require('child_process');
const WebSocket = require('ws');
const ADB = process.env.LOCALAPPDATA + '/Android/Sdk/platform-tools/adb.exe';
const adb = (...a) => execFileSync(ADB, a, { encoding: 'utf8' });
async function connect() {
  let socks = [];
  for (let i = 0; i < 30 && !socks.length; i++) {
    socks = adb('shell', 'cat', '/proc/net/unix').split('\n').map((l) => l.trim().split(' ').pop()).filter((s) => s && s.includes('webview_devtools_remote'));
    if (!socks.length) await new Promise((r) => setTimeout(r, 500));
  }
  if (!socks.length) throw new Error('no webview devtools socket');
  await new Promise((r) => setTimeout(r, 1500));
  adb('forward', 'tcp:9333', 'localabstract:' + socks[0].replace(/^@/, ''));
  const list = await (await fetch('http://127.0.0.1:9333/json')).json();
  const page = list.find((p) => p.url.includes('appassets'));
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((r) => ws.once('open', r));
  let id = 0; const waiters = {};
  ws.on('message', (m) => { const d = JSON.parse(m); if (d.id && waiters[d.id]) { waiters[d.id](d); delete waiters[d.id]; } });
  const call = (method, params) => new Promise((r) => { const i = ++id; waiters[i] = r; ws.send(JSON.stringify({ id: i, method, params })); });
  const evaluate = async (expr) => { const r = await call('Runtime.evaluate', { expression: expr, awaitPromise: true, returnByValue: true }); if (r.result.exceptionDetails) throw new Error(JSON.stringify(r.result.exceptionDetails)); return r.result.result.value; };
  return { evaluate, close: () => ws.close(), url: page.url };
}
function screenshot(file) { const buf = execFileSync(ADB, ['exec-out', 'screencap', '-p'], { maxBuffer: 50e6 }); require('fs').writeFileSync(file, buf); }
module.exports = { connect, adb, screenshot };
