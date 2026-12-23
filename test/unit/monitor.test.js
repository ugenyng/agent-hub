'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { Monitor, HEAL_MAX, HEAL_GAP } = require('../../src/main/monitor');
const { History } = require('../../src/main/history');
const { Settings } = require('../../src/main/settings');

function setup({ agent = {}, settings = {}, status = {} } = {}) {
  const t = { now: new Date(2030, 0, 1, 12).getTime(), sent: [], controls: [], alerts: [], state: { a: 'running' }, extra: status };
  const agents = [{ id: 'a', name: 'A', type: 'service', launchLabel: 'x', ...agent }];
  const conf = new Settings(null);
  Object.assign(conf.data, { tgEnabled: true, tgDelayMin: 0, tgDigest: false, ...settings });
  t.agents = agents;
  t.settings = conf;
  t.history = new History(null, { now: () => t.now });
  t.monitor = new Monitor({
    provider: {
      statuses: async (list) => Object.fromEntries(list.map((x) => [x.id, { id: x.id, state: t.state[x.id], detail: [], ...t.extra }])),
      hostLoad: async () => ({ cpu: 5, ramUsed: 1, ramTotal: 8 }),
      control: async (a, action) => { t.controls.push(action); return { ok: !t.refuse, msg: '' }; }
    },
    loadAgents: () => agents, history: t.history, settings: conf, now: () => t.now, sendTelegram: (text) => t.sent.push(text)
  });
  t.monitor.on('alert', (a, kind) => t.alerts.push(kind));
  t.poll = async (state, ms = 20000) => { t.now += ms; if (state) t.state.a = state; return t.monitor.poll(); };
  t.kinds = () => t.history.events.map((e) => e.kind);
  return t;
}

test('one alert when it goes down, one when it is back', async () => {
  const t = setup();
  for (const s of ['running', 'stopped', 'stopped', 'running', 'running']) await t.poll(s);
  assert.deepEqual(t.alerts, ['down', 'up']);
  assert.deepEqual(t.kinds(), ['down', 'up']);
  assert.equal(t.sent.length, 2);
  assert.match(t.sent[1], /is back/);
});

test('a short outage stays out of Telegram, a long one gets in', async () => {
  const t = setup({ settings: { tgDelayMin: 3 } });
  for (const s of ['running', 'stopped', 'running']) await t.poll(s, 60000);
  assert.equal(t.sent.length, 0);
  for (const s of ['stopped', 'stopped', 'stopped', 'stopped', 'stopped']) await t.poll(s, 60000);
  assert.equal(t.sent.length, 1);
});

test('no Telegram in quiet hours', async () => {
  const t = setup({ settings: { tgQuietFrom: 11, tgQuietTo: 14 } });
  for (const s of ['running', 'stopped']) await t.poll(s);
  assert.equal(t.sent.length, 0);
});

test('auto restart: limited attempts with a pause between them', async () => {
  const t = setup({ agent: { autoheal: true } });
  await t.poll('running');
  await t.poll('stopped');
  await t.poll('stopped', 1000);
  assert.equal(t.controls.length, 1, 'waits before the second attempt');
  for (let i = 0; i < 8; i++) await t.poll('stopped', HEAL_GAP + 1);
  assert.equal(t.controls.length, HEAL_MAX);
});

test('no auto restart for a service that was already down, or without the flag', async () => {
  const t = setup({ agent: { autoheal: true } });
  await t.poll('stopped'); await t.poll('stopped');
  const u = setup();
  await u.poll('running'); await u.poll('stopped');
  assert.deepEqual([...t.controls, ...u.controls], []);
});

test('a manual stop raises no alert and is not undone', async () => {
  const t = setup({ agent: { autoheal: true } });
  await t.poll('running');
  await t.monitor.control(t.agents[0], 'stop');
  await t.poll('stopped'); await t.poll('stopped', 5 * HEAL_GAP);
  assert.deepEqual([t.controls, t.alerts, t.sent, t.kinds()], [['stop'], [], [], ['manual']]);
  assert.equal(t.history.availability('a', 24), 100, 'a planned stop is not an outage');
});

test('a manual stop that failed changes nothing', async () => {
  const t = setup();
  await t.poll('running');
  t.refuse = true;
  await t.monitor.control(t.agents[0], 'stop');
  await t.poll('stopped');
  assert.deepEqual(t.alerts, ['down']);
});

test('a metric that stopped moving is reported once', async () => {
  const t = setup({ agent: { metricStallHours: 1 }, status: { metric: '5 items' } });
  for (let i = 0; i < 6; i++) await t.poll('running', 1200000);
  assert.deepEqual(t.kinds(), ['stall']);
  t.extra = { metric: '6 items' };
  const map = await t.poll('running');
  assert.equal(map.a.stalledFor, undefined);
});

test('names the dependency that is down', async () => {
  const t = setup({ agent: { dependsOn: ['b'] } });
  t.agents.push({ id: 'b', name: 'Base', type: 'service' });
  t.state.b = 'stopped';
  assert.equal((await t.poll('stopped')).a.causeHint, 'Base');
});

test('the daily summary goes out once a day', async () => {
  const t = setup({ settings: { tgDigest: true, tgDigestHour: 12 } });
  await t.poll('running'); await t.poll('running');
  assert.equal(t.sent.length, 1);
  await t.poll('running', 24 * 3600000);
  assert.equal(t.sent.length, 2);
});
