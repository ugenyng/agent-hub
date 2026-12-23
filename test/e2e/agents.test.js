'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const path = require('path');
const { open, tempDir, SEEN } = require('./helper');

test('first start on a clean Mac, then add, edit and delete an agent', async (t) => {
  const h = await open(t);
  const { page } = h;
  assert.match(await h.text('.help-head'), /Welcome/);
  await page.click('.help-foot [data-close]');
  assert.match(await h.text('.empty-state'), /No agents yet/);

  await page.click('[data-add-agent]');
  await page.click('#editor-save');
  assert.match(await h.text('#toast'), /Enter a name/);
  await page.fill('#f-name', 'My Folder');
  await page.selectOption('#f-type', 'app');
  await page.fill('#f-group', 'Tools');
  await page.fill('#f-folder', h.dir);
  await page.click('#editor-save');
  await page.click('.nav-item[data-agent="my-folder"]');
  await page.waitForSelector('.d-hero .badge.ready');

  await page.click('.d-edit');
  await page.fill('#f-name', 'Renamed <b>');
  await page.click('#editor-save');
  await page.waitForFunction(() => document.querySelector('.d-name').textContent === 'Renamed <b>');
  assert.equal(h.read('registry.json').groups[0].agents[0].name, 'Renamed <b>');

  await page.click('.d-edit');
  await page.click('#editor-delete');
  await page.click('#editor-delete');
  await page.waitForSelector('.empty-state');
  assert.deepEqual(h.read('registry.json').groups, []);
  assert.equal(h.read('settings.json').introSeen, true);
  assert.deepEqual(h.errors, []);
});

test('finds launchd jobs that are not in the registry', async (t) => {
  const dir = tempDir();
  const agents = path.join(dir, 'home', 'Library', 'LaunchAgents');
  fs.mkdirSync(agents, { recursive: true });
  const json = path.join(dir, 'job.json');
  fs.writeFileSync(json, JSON.stringify({ Label: 'com.example.night-owl', ProgramArguments: ['/bin/echo', 'hi'], StartInterval: 3600, WorkingDirectory: dir }));
  execFileSync('/usr/bin/plutil', ['-convert', 'xml1', '-o', path.join(agents, 'com.example.night-owl.plist'), json]);
  const h = await open(t, { dir, files: SEEN });
  const { page } = h;
  await page.click('[data-scan]');
  await page.click('[data-import="com.example.night-owl"]');
  assert.equal(await page.inputValue('#f-name'), 'Night owl');
  await page.click('#editor-save');
  await page.waitForSelector('.nav-item[data-agent]');
  const saved = h.read('registry.json').groups[0].agents[0];
  assert.deepEqual([saved.launchLabel, saved.schedule, saved.folder], ['com.example.night-owl', 'periodic', dir]);
  assert.deepEqual(h.errors, []);
});
