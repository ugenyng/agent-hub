'use strict';
// Takes the README screenshots and makes the banner from them. The agents in them are invented.
// Run with: npm run screenshots
// It captures the real window with its title bar, so macOS asks once to allow Screen Recording for the terminal.
const { _electron } = require('playwright-core');
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const OUT = path.join(ROOT, 'docs', 'images');
const TEMP = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-shots-'));

// Converts to sRGB and drops the metadata that macOS adds, such as the capture time.
function clean(file) {
  execFileSync('/usr/bin/sips', ['-m', '/System/Library/ColorSync/Profiles/sRGB Profile.icc', file], { stdio: 'ignore' });
  const png = fs.readFileSync(file);
  const parts = [png.subarray(0, 8)];
  for (let i = 8; i < png.length;) {
    const end = i + 12 + png.readUInt32BE(i);
    if (['IHDR', 'iCCP', 'sRGB', 'IDAT', 'IEND'].includes(png.toString('latin1', i + 4, i + 8))) parts.push(png.subarray(i, end));
    i = end;
  }
  fs.writeFileSync(file, Buffer.concat(parts));
}

async function open(name, args = []) {
  const app = await _electron.launch({
    args: [ROOT, ...args, '--force-device-scale-factor=2'],
    env: { ...process.env, HOME: TEMP, AGENT_HUB_DATA_DIR: path.join(TEMP, name), AGENT_HUB_BACKGROUND: '1' }
  });
  const page = await app.firstWindow();
  page.setDefaultTimeout(8000);
  page.on('pageerror', (e) => { console.error('page error:', e.message); process.exitCode = 1; });
  // Windows blur the desktop behind them. Paint a solid colour, so that nothing of it gets into the picture.
  await page.addStyleTag({ content: 'html{background:#0d101b} html[data-theme="light"]{background:#eef1f7}' });
  await page.waitForSelector('.nav-item[data-agent]');
  const id = (await app.evaluate(({ BrowserWindow }) => {
    const win = BrowserWindow.getAllWindows()[0];
    win.setIgnoreMouseEvents(true); // the real pointer must not open a tooltip
    return win.getMediaSourceId();
  })).split(':')[1];
  await page.mouse.move(420, 8); // an empty spot of the title bar
  return {
    app, page,
    shot: async (file) => {
      await page.waitForTimeout(600);
      const out = path.join(OUT, `${file}.png`);
      execFileSync('/usr/sbin/screencapture', ['-x', '-o', `-l${id}`, out]);
      clean(out);
    },
    quit: () => app.evaluate(({ app: a }) => a.exit(0)).catch(() => {})
  };
}

async function demo() {
  const { app, page, shot, quit } = await open('demo', ['--demo']);
  await page.waitForSelector('.mcard');
  await shot('overview');
  await page.click('.nav-item[data-agent="news-scout"]');
  await shot('agent');
  await page.click('.nav-item.nav-ov');
  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu:action', 'palette'));
  await page.waitForSelector('.palette');
  await shot('palette');
  await page.keyboard.press('Escape');
  await page.evaluate(() => window.hub.settingsSet({ theme: 'light' }));
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });
  await shot('overview-light');
  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await page.click('#compact-btn');
  await shot('compact');
  await quit();
}

// The demo never runs commands, so the question about a command needs a registry of its own.
async function permission() {
  const example = JSON.parse(fs.readFileSync(path.join(ROOT, 'examples', 'registry.example.json'), 'utf8'));
  const groups = example.groups
    .map((g) => ({ ...g, agents: g.agents.filter((a) => a.type !== 'service' && !a.url).map(({ dependsOn, ...a }) => a) }))
    .filter((g) => g.agents.length);
  for (const a of groups.flatMap((g) => g.agents)) fs.mkdirSync(a.folder.replace('~', TEMP), { recursive: true });
  const data = path.join(TEMP, 'permission');
  fs.mkdirSync(data);
  fs.writeFileSync(path.join(data, 'registry.json'), JSON.stringify({ groups }));
  fs.writeFileSync(path.join(data, 'settings.json'), JSON.stringify({ introSeen: true, notify: false }));

  const { page, shot, quit } = await open('permission');
  await page.click('.nav-item[data-agent="weekly-brief"]');
  page.click('[data-act="run"]').catch(() => {}); // opens the question, which is never answered
  await page.waitForTimeout(800);
  await shot('permission');
  await quit();
}

// The banner is also the social preview picture of the repository: 1280 x 640 points, under 1 MB.
async function banner() {
  const app = await _electron.launch({ args: [path.join(__dirname, 'banner.js')], env: { ...process.env, HOME: TEMP } });
  await new Promise((ok) => app.on('close', ok));
  clean(path.join(OUT, 'banner.png'));
}

(async () => {
  fs.mkdirSync(OUT, { recursive: true });
  await demo();
  await permission();
  await banner();
})()
  .catch((e) => { console.error(e); process.exitCode = 1; })
  .finally(() => fs.rmSync(TEMP, { recursive: true, force: true }));
