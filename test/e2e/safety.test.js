'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { open, tempDir, SEEN, registry } = require('./helper');

test('a metric command runs only after approval, a cancelled one never', async (t) => {
  const dir = tempDir();
  const mark = path.join(dir, 'ran');
  const agent = { id: 'm', name: 'Meter', type: 'app', folder: dir, run: `touch '${mark}-run'`, metric: { type: 'cmd', cmd: `touch '${mark}'; echo 42 items` } };
  const h = await open(t, { dir, files: { ...SEEN, 'registry.json': registry(agent) } });
  const { app, page } = h;
  const answer = (n) => app.evaluate(({ dialog }, response) => { dialog.showMessageBox = async (_w, o) => { global.asked = o; return { response }; }; }, n);
  await page.waitForSelector('.notice.info');
  await page.click('.nav-item[data-agent="m"]');

  await answer(1);
  await page.click('[data-act="approve-metric"]');
  await answer(2);
  await page.click('[data-act="run"]');
  await page.waitForTimeout(500);
  const asked = await app.evaluate(() => global.asked);
  assert.ok(asked.detail.startsWith(agent.run), 'the dialog shows the exact command');
  assert.equal(asked.buttons[asked.defaultId], 'Cancel');
  assert.equal(fs.existsSync(mark) || fs.existsSync(`${mark}-run`), false);

  await answer(0);
  await page.click('[data-act="approve-metric"]');
  await page.waitForFunction(() => /42 items/.test(document.querySelector('.charts')?.textContent));
  assert.deepEqual(h.errors, []);
});

test('a broken registry file is explained and kept', async (t) => {
  const h = await open(t, { files: { ...SEEN, 'registry.json': '{ oops' } });
  await h.page.waitForSelector('.notice.bad');
  assert.match(await h.text('.notice.bad'), /cannot be read/);
  await h.quit();
  assert.equal(fs.readFileSync(path.join(h.data, 'registry.json'), 'utf8'), '{ oops');
});

test('the window is locked down and the token never reaches it', async (t) => {
  const h = await open(t, { files: { 'settings.json': { introSeen: true, tgToken: '123456:SECRET-SECRET' }, 'registry.json': registry({ id: 'x', name: '<img src=x onerror="window.hacked=1">', type: 'app' }) } });
  const { app, page } = h;
  await page.click('.nav-item[data-agent="x"]');
  const seen = await page.evaluate(async () => ({
    settings: JSON.stringify(await window.hub.settingsGet()), hacked: window.hacked, node: typeof window.require, eval: (() => { try { return new Function('return 1')(); } catch { return 'blocked'; } })(),
    net: await fetch('https://example.invalid/').then(() => 'open', () => 'blocked')
  }));
  assert.ok(!seen.settings.includes('SECRET'));
  assert.deepEqual([seen.hacked, seen.node, seen.eval, seen.net], [undefined, 'undefined', 'blocked', 'blocked']);
  await page.evaluate(() => { location.href = 'data:text/html,hi'; });
  await page.waitForTimeout(300);
  assert.match(page.url(), /index\.html$/);
  assert.equal((await app.windows()).length, 1);
});
