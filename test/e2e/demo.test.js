'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { open, SEEN, registry } = require('./helper');

test('demo: every screen opens, buttons work, the real registry stays untouched', async (t) => {
  const own = registry({ id: 'own', name: 'Own', type: 'app', folder: '/' });
  const h = await open(t, { args: ['--demo'], files: { ...SEEN, 'registry.json': own } });
  const { app, page } = h;
  await page.waitForSelector('.mcard');
  assert.equal(await page.locator('.nav-item[data-agent]').count(), 10);
  assert.match(await h.text('.hh-t'), /1 service is not answering/);

  for (const id of await page.locator('.nav-item[data-agent]').evaluateAll((l) => l.map((x) => x.dataset.agent))) {
    await page.click(`.nav-item[data-agent="${id}"]`);
    assert.doesNotMatch(await h.text('#main'), /undefined|NaN|null|\[object/, id);
  }
  await page.click('.nav-item[data-agent="reply-drafter"]');
  await page.click('.act-grid [data-act="restart"]');
  await page.click('.confirm-bar .stop');
  await page.waitForSelector('.d-hero .badge.running');
  await page.click('[data-act="logs"]');
  await page.waitForSelector('.d-logs');
  await page.click('[data-range="7d"]');
  await page.waitForSelector('[data-range="7d"].on');

  await page.click('#notify');
  await page.waitForSelector('#nf-list .ev-row');
  await page.keyboard.press('Escape');
  await page.click('#settings');
  await page.click('[data-t="light"]');
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'light');
  await page.keyboard.press('Escape');
  await page.click('#help');
  await page.click('[data-tour-start]');
  for (let i = 0; i < 6; i++) await page.click('[data-tour="next"]');
  await page.waitForSelector('.tour-overlay', { state: 'detached' });

  await app.evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].webContents.send('menu:action', 'palette'));
  await page.fill('#pal-input', 'vector');
  await page.keyboard.press('Enter');
  await page.waitForSelector('.d-hero');
  await page.click('#compact-btn');
  await page.waitForSelector('#cx-expand');
  await page.click('#cx-expand');
  await page.waitForSelector('#topbar', { state: 'visible' });

  await page.click('#demo-pill');
  await page.waitForSelector('.nav-item[data-agent="own"]');
  assert.deepEqual(h.read('registry.json'), own);
  assert.deepEqual(h.errors, []);
});
