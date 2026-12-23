'use strict';
// Renders the SVG sources in assets/ to PNG and builds the macOS .icns file.
// Run with: npm run icons
const { app, BrowserWindow } = require('electron');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ASSETS = path.join(__dirname, '..', 'assets');
app.setPath('userData', fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-icons-')));
app.commandLine.appendSwitch('force-color-profile', 'srgb');
if (app.dock) app.dock.hide();

app.whenReady().then(async () => {
  const win = new BrowserWindow({ show: false, webPreferences: { sandbox: true } });
  await win.loadURL('data:text/html,<title>icons</title>');

  // `scale` leaves the margin that macOS expects around an app icon: 824 of 1024 points.
  const render = async (svgFile, size, scale = 1) => {
    const src = `data:image/svg+xml;base64,${fs.readFileSync(path.join(ASSETS, svgFile)).toString('base64')}`;
    const url = await win.webContents.executeJavaScript(`(async () => {
      const img = new Image(${size}, ${size});
      img.src = ${JSON.stringify(src)};
      await img.decode();
      const c = document.createElement('canvas');
      c.width = c.height = ${size};
      const s = ${size * scale}, o = (${size} - s) / 2;
      c.getContext('2d').drawImage(img, o, o, s, s);
      return c.toDataURL('image/png');
    })()`);
    return Buffer.from(url.split(',')[1], 'base64');
  };

  const set = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-iconset-')), 'icon.iconset');
  fs.mkdirSync(set);
  for (const size of [16, 32, 128, 256, 512]) {
    fs.writeFileSync(path.join(set, `icon_${size}x${size}.png`), await render('logo.svg', size, 824 / 1024));
    fs.writeFileSync(path.join(set, `icon_${size}x${size}@2x.png`), await render('logo.svg', size * 2, 824 / 1024));
  }
  execFileSync('/usr/bin/iconutil', ['-c', 'icns', '-o', path.join(ASSETS, 'icon.icns'), set]);
  fs.writeFileSync(path.join(ASSETS, 'logo.png'), await render('logo.svg', 1024));
  fs.writeFileSync(path.join(ASSETS, 'trayTemplate.png'), await render('tray.svg', 18));
  fs.writeFileSync(path.join(ASSETS, 'trayTemplate@2x.png'), await render('tray.svg', 36));
  app.quit();
}).catch((e) => { console.error(e); app.exit(1); });
