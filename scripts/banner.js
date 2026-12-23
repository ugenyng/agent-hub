'use strict';
// Makes docs/images/banner.png from the logo and the real overview screenshot.
// Runs as the last step of: npm run screenshots
const { app, BrowserWindow } = require('electron');
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const data = (type, ...file) => `data:image/${type};base64,${fs.readFileSync(path.join(ROOT, ...file)).toString('base64')}`;
app.commandLine.appendSwitch('force-color-profile', 'srgb');
if (app.dock) app.dock.hide();

const html = () => `<!doctype html><meta charset="utf-8"><style>
  * { margin: 0; box-sizing: border-box; }
  body { width: 1280px; height: 640px; overflow: hidden; position: relative; color: #fff; font-family: "Helvetica Neue", Arial, sans-serif;
    background: linear-gradient(180deg, #2c5cc4, #143074); }
  .text { position: absolute; left: 72px; top: 0; height: 640px; width: 400px; display: flex; flex-direction: column; justify-content: center; }
  .text img { width: 148px; }
  h1 { font-size: 72px; letter-spacing: -2px; line-height: 1; margin: 34px 0 20px; }
  p { font-size: 27px; line-height: 1.35; color: #d8e3ff; }
  .shot { position: absolute; left: 520px; top: 84px; width: 900px; border-radius: 12px; box-shadow: 0 30px 80px rgba(0, 0, 0, .55), 0 0 0 1px rgba(255, 255, 255, .14); }
</style>
<div class="text"><img src="${data('svg+xml', 'assets', 'logo.svg')}"><h1>Agent Hub</h1><p>One window for the AI agents, services and scripts on your Mac</p></div>
<img class="shot" src="${data('png', 'docs', 'images', 'overview.png')}">`;

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, width: 1280, height: 640, useContentSize: true, webPreferences: { sandbox: true, offscreen: { deviceScaleFactor: 2 } } });
  await win.loadURL('about:blank');
  await win.webContents.executeJavaScript(`document.open(); document.write(${JSON.stringify(html())}); document.close();
    Promise.all([...document.images].map((i) => i.decode()))`);
  await new Promise((ok) => setTimeout(ok, 500));
  fs.writeFileSync(path.join(ROOT, 'docs', 'images', 'banner.png'), (await win.webContents.capturePage()).toPNG());
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
