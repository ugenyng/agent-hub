'use strict';
// Checks dist/Agent Hub.app the way a stranger would get it: a copy in another folder, an
// empty home and no source code around. Run with: npm run smoke (after npm run pack)
const assert = require('node:assert/strict');
const { execFileSync, spawn } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { chromium } = require('playwright-core');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-smoke-'));
const app = path.join(dir, 'Agent Hub.app');
const bin = path.join(app, 'Contents', 'MacOS', 'Agent Hub');
execFileSync('/usr/bin/ditto', [path.join(__dirname, '..', 'dist', 'Agent Hub.app'), app]);

const env = (name, extra) => {
  const home = path.join(dir, name);
  fs.mkdirSync(home, { recursive: true });
  return { HOME: home, PATH: '/usr/bin:/bin', TMPDIR: os.tmpdir(), AGENT_HUB_DATA_DIR: path.join(home, 'data'), AGENT_HUB_BACKGROUND: '1', ...extra };
};
const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function session(name, args, check) {
  const child = spawn(bin, ['--remote-debugging-port=0', ...args], { cwd: '/', env: env(name) });
  let log = '';
  child.stderr.on('data', (d) => { log += d; });
  try {
    for (let i = 0; i < 100 && !/ws:\/\/\S+/.test(log); i++) await wait(100);
    const address = log.match(/ws:\/\/\S+/);
    assert.ok(address, `the app did not start:\n${log}`);
    const browser = await chromium.connectOverCDP(address[0]);
    let page;
    for (let i = 0; i < 50 && !page; i++) { page = browser.contexts()[0].pages().find((p) => p.url().endsWith('index.html')); if (!page) await wait(100); }
    page.setDefaultTimeout(8000);
    await check(page);
    if (process.argv[2]) await page.screenshot({ path: path.join(process.argv[2], `packaged-${name}.png`) });
    await browser.close();
    assert.doesNotMatch(log, /\[window\]|poll failed|Error:/, log);
    console.log(`ok: ${name}`);
  } finally { child.kill(); }
}

(async () => {
  execFileSync('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  await Promise.all([
    session('first-start', [], async (page) => {
      await page.waitForSelector('.empty-state');
      assert.match(await page.innerText('.help-head'), /Welcome/);
      assert.equal(await page.evaluate(() => document.querySelector('.es-logo').naturalWidth > 0), true);
      assert.equal((await page.evaluate(() => window.hub.appInfo())).version, require('../package.json').version);
    }),
    session('demo', ['--demo'], async (page) => {
      await page.waitForSelector('.mcard');
      assert.equal(await page.locator('.nav-item[data-agent]').count(), 10);
    })
  ]);

  // The binary must not work as a plain Node.js, and a changed app.asar must not start.
  const node = spawn(bin, ['-e', 'console.log("NODE" + 1)'], { env: env('node', { ELECTRON_RUN_AS_NODE: '1' }) });
  let out = '';
  node.stdout.on('data', (d) => { out += d; });
  await wait(1500);
  node.kill();
  assert.ok(!out.includes('NODE1'), 'runs as Node.js');
  console.log('ok: does not run as Node.js');

  const asar = path.join(app, 'Contents', 'Resources', 'app.asar');
  const bytes = fs.readFileSync(asar);
  bytes.write('X', bytes.indexOf('src'));
  fs.writeFileSync(asar, bytes);
  const code = await new Promise((ok) => {
    const p = spawn(bin, [], { env: env('tampered') });
    const timer = setTimeout(() => { p.kill(); ok('started'); }, 5000);
    p.on('exit', (c, signal) => { clearTimeout(timer); ok(c || signal); });
  });
  assert.notEqual(code, 'started');
  console.log('ok: a changed app does not start');
  fs.rmSync(dir, { recursive: true, force: true });
})().catch((e) => { console.error(e); process.exit(1); });
