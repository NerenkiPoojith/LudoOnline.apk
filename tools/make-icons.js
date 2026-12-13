// Renders the app icon (four coloured quarters + white centre on navy) to PNG files for the website.
// Usage: node make-icons.js   -> app/src/main/assets/www/icons/*.png
const puppeteer = require('puppeteer-core');
const path = require('path');
const fs = require('fs');
const OUT = path.resolve(__dirname, '../app/src/main/assets/www/icons');

// pad = share of the canvas kept clear around the logo (maskable icons need ~20% safe margin)
const html = (size, pad, rounded) => `<!doctype html><html><body style="margin:0;background:transparent">
<div style="width:${size}px;height:${size}px;background:#14123A;border-radius:${rounded ? size * 0.22 : 0}px;display:grid;place-items:center;overflow:hidden">
  <div style="width:${size * (1 - 2 * pad)}px;height:${size * (1 - 2 * pad)}px;display:grid;place-items:center">
    <div style="width:70.7%;height:70.7%;transform:rotate(45deg);border-radius:${size * 0.06}px;overflow:hidden;display:grid;grid-template-columns:1fr 1fr;position:relative">
      <i style="background:#EF4B4B"></i><i style="background:#22B573"></i><i style="background:#3F8CFF"></i><i style="background:#FFC542"></i>
      <b style="position:absolute;inset:34%;background:#fff;border-radius:50%"></b>
    </div>
  </div>
</div></body></html>`;

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  const browser = await puppeteer.launch({ executablePath: 'C:/Program Files/Google/Chrome/Application/chrome.exe', headless: true });
  try {
    const page = await browser.newPage();
    const jobs = [
      ['icon-192.png', 192, 0.12, true],
      ['icon-512.png', 512, 0.12, true],
      ['icon-maskable-512.png', 512, 0.2, false],
      ['apple-touch-icon.png', 180, 0.12, false]
    ];
    for (const [name, size, pad, rounded] of jobs) {
      await page.setViewport({ width: size, height: size });
      await page.setContent(html(size, pad, rounded));
      await page.screenshot({ path: path.join(OUT, name), omitBackground: true, clip: { x: 0, y: 0, width: size, height: size } });
      console.log('wrote', name);
    }
  } finally { await browser.close(); }
})();
