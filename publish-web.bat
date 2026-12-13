@echo off
rem Rebuilds the website (docs\) and publishes it to https://nerenkipoojith.github.io/LudoOnline.apk/
rem The live site is served by GitHub Pages from the gh-pages branch (a copy of docs\).
rem Run build.bat first if the app changed, so the "Get the app" download is the latest APK.
setlocal
cd /d "%~dp0"
node tools\build-web.js || exit /b 1
git add -A
git commit -m "Update website"
git push origin main || exit /b 1
git branch -D gh-pages-publish >nul 2>&1
git subtree split --prefix docs -b gh-pages-publish || exit /b 1
git push --force origin gh-pages-publish:gh-pages || exit /b 1
git branch -D gh-pages-publish >nul
echo.
echo Published. The site updates in about a minute: https://nerenkipoojith.github.io/LudoOnline.apk/
