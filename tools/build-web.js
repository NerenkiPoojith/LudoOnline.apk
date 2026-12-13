// Builds the website version into ../docs (ready for GitHub Pages or any static host).
// The site is the same game as the app (app/src/main/assets/www) plus the APK as a download.
// Usage: node build-web.js
const fs = require('fs');
const path = require('path');
const ROOT = path.resolve(__dirname, '..');
const WWW = path.join(ROOT, 'app/src/main/assets/www');
const OUT = path.join(ROOT, 'docs');
const APK = path.join(ROOT, 'LudoOnline.apk');

fs.rmSync(OUT, { recursive: true, force: true });
fs.cpSync(WWW, OUT, { recursive: true });
fs.writeFileSync(path.join(OUT, '.nojekyll'), '');   // GitHub Pages: serve files as they are

if (fs.existsSync(APK)) {
  fs.mkdirSync(path.join(OUT, 'download'), { recursive: true });
  fs.copyFileSync(APK, path.join(OUT, 'download/LudoOnline.apk'));
} else {
  console.warn('LudoOnline.apk not found: the "Get the Android app" link will not work. Run build.bat first.');
}

// Link previews (WhatsApp etc.) need absolute URLs: add them when the site address is known.
const cfg = fs.readFileSync(path.join(OUT, 'config.js'), 'utf8');
const m = cfg.match(/webUrl\s*=\s*'([^']*)'/);
const site = m && m[1] ? m[1].replace(/\/?$/, '/') : '';
if (site) {
  const idx = path.join(OUT, 'index.html');
  const html = fs.readFileSync(idx, 'utf8').replace('<meta property="og:type" content="website">',
    '<meta property="og:type" content="website">\n<meta property="og:url" content="' + site + '">\n<meta property="og:image" content="' + site + 'icons/icon-512.png">');
  fs.writeFileSync(idx, html);
}

// Cache busting: GitHub Pages lets browsers keep files for 10 minutes, so give each script and
// stylesheet a ?v=<content hash> to make every update reach players straight away.
{
  const crypto = require('crypto');
  const idx = path.join(OUT, 'index.html');
  let html = fs.readFileSync(idx, 'utf8');
  html = html.replace(/(src|href)="([\w.-]+\.(?:js|css))"/g, (all, attr, file) => {
    const f = path.join(OUT, file);
    if (!fs.existsSync(f)) return all;
    const v = crypto.createHash('sha1').update(fs.readFileSync(f)).digest('hex').slice(0, 8);
    return attr + '="' + file + '?v=' + v + '"';
  });
  fs.writeFileSync(idx, html);
}

const files = [];
(function walk(d) { for (const f of fs.readdirSync(d)) { const p = path.join(d, f); if (fs.statSync(p).isDirectory()) walk(p); else files.push([path.relative(OUT, p), fs.statSync(p).size]); } })(OUT);
console.log('Website built in docs/ (' + files.length + ' files, ' + Math.round(files.reduce((a, f) => a + f[1], 0) / 1024) + ' KB)' + (site ? ' for ' + site : ''));
