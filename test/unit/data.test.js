'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { History, HOUR } = require('../../src/main/history');
const { Settings } = require('../../src/main/settings');
const { inQuietHours, buildDigest } = require('../../src/main/telegram');
const { createDemoProvider, seedDemoHistory } = require('../../src/main/demo');
const { flatten } = require('../../src/main/registry');
const F = require('../../src/renderer/format');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-test-'));

test('history: charts, uptime, save and load', () => {
  let now = 1000 * HOUR;
  const file = path.join(dir, 'history.json');
  const h = new History(file, { now: () => now });
  for (let i = 0; i < 200; i++) { h.add('cpu', 'a', i); h.recordUp('a', i !== 199); now += HOUR; }
  assert.equal(h.recent('cpu', 'a').length, 32);
  assert.equal(h.series('a').cpu.length, 168);
  assert.ok(h.availability('a', 168) < 100);
  assert.equal(h.availability('nobody', 24), null);
  h.addEvent({ id: 'a', name: 'A' }, 'down', 'stopped');
  h.rename('a', 'b');
  h.flush();
  const again = new History(file, { now: () => now }).load();
  assert.equal(again.series('b').cpu.length, 168);
  assert.equal(again.allEvents()[0].id, 'b');
  again.forget('b');
  assert.deepEqual([again.series('b').cpu, again.allEvents()], [[], []]);
  fs.writeFileSync(file, 'broken');
  assert.deepEqual(new History(file).load().allEvents(), []);
});

test('uptime never rounds an outage up to 100%', () => {
  const h = new History(null);
  for (let i = 0; i < 5000; i++) h.recordUp('a', i !== 0);
  assert.equal(h.availability('a', 24), 99.9);
});

test('settings: the token stays inside, bad values are refused', () => {
  const file = path.join(dir, 'settings.json');
  const s = new Settings(file);
  assert.deepEqual(s.patch({ tgToken: '123:abc', tgChatId: '-100', pollSec: 1, theme: 'x', bounds: 'evil', lastDigestDay: 'evil' }), []);
  assert.deepEqual([s.get('pollSec'), s.get('theme'), s.get('bounds'), s.get('lastDigestDay')], [5, 'dark', null, '']);
  assert.deepEqual(s.patch({ tgToken: 'not a token' }), ['tgToken']);
  assert.equal(s.get('tgToken'), '123:abc');
  assert.ok(!JSON.stringify(s.public()).includes('123:abc'));
  assert.equal(s.public().tgTokenSet, true);
  assert.equal(new Settings(file).get('tgToken'), '123:abc');
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
});

test('quiet hours and the summary', () => {
  assert.deepEqual([22, 23, 3, 9].map((h) => inQuietHours(h, 23, 9)), [false, true, true, false]);
  assert.equal(inQuietHours(5, 7, 7), false);
  const history = new History(null);
  const a = { id: 'a', name: '<A>' };
  history.addEvent(a, 'down', 'stopped');
  const text = buildDigest({ agents: [a], statuses: { a: { state: 'stopped' } }, history });
  assert.match(text, /Incidents: 1/);
  assert.match(text, /Down now: &lt;A&gt;/);
});

test('the demo covers every example agent and answers to buttons', async () => {
  const agents = flatten(JSON.parse(fs.readFileSync(path.join(__dirname, '../../examples/registry.example.json'), 'utf8')));
  const demo = createDemoProvider();
  const drafter = agents.find((a) => a.id === 'reply-drafter');
  const map = await demo.statuses(agents);
  for (const a of agents) assert.ok(!['idle', 'missing'].includes(map[a.id].state), a.id);
  assert.equal(map['reply-drafter'].state, 'degraded');
  await demo.control(drafter, 'restart');
  assert.equal((await demo.statuses(agents))['reply-drafter'].state, 'running');
  await demo.control(drafter, 'stop');
  assert.equal((await demo.statuses(agents))['reply-drafter'].state, 'stopped');
  const h = new History(null);
  seedDemoHistory(h, agents);
  assert.ok(h.allEvents().length > 3);
  for (const s of ['metric', 'cpu', 'ram']) for (const list of Object.values(h.live[s])) assert.ok(list.every(Number.isFinite));
});

test('window text helpers', () => {
  assert.equal(F.esc('<a href="x">\'&'), '&lt;a href=&quot;x&quot;&gt;&#39;&amp;');
  assert.equal(F.slug('  Ünï Bot #2 '), 'u-ni-bot-2'.replace('u-ni', F.slug('Ünï')));
  assert.equal(F.slug('新しい'), '');
  assert.equal(F.maskAuth('admin / secret'), 'admin / ••••••');
  assert.equal(F.maskAuth('secret'), '••••••');
  assert.equal(F.notAnswering(1), '1 service is not answering');
  assert.equal(F.notAnswering(2), '2 services are not answering');
  assert.match(F.areaChart([1]), /Collecting/);
  for (const data of [[5, 5, 5], [1, 2], [{ h: 1, v: 3 }, { h: 2, v: 4 }]]) assert.ok(!/NaN|Infinity/.test(F.areaChart(data)));
  assert.match(F.timeline([{ kind: 'down', at: Date.now() - 1000 }]), /tl-dot down/);
  assert.equal(F.lastHours([{ h: 1 }, { h: 9e15 }], 24).length, 1);
});

test('the report has no logins, commands or paths', () => {
  const a = { id: 'a', name: 'A', type: 'service', port: 1, auth: 'u / pass', run: 'rm x', folder: '/Users/me/x', log: '/Users/me/l' };
  const text = F.report({ registry: { groups: [{ title: 'G', agents: [a] }] }, statuses: { a: { state: 'running', cpu: 3, rssMb: 2048 } }, system: null });
  assert.match(text, /\*\*A\*\*: Running · port 1 · CPU 3% · 2\.0 GB/);
  assert.ok(!/pass|rm x|\/Users/.test(text));
});
