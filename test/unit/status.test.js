'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const S = require('../../src/main/status');

const HOUR = 3600000;
const NOW = 1_800_000_000_000;
const sys = (over = {}) => ({ jobs: new Map(), ports: new Set(), procs: new Map(), ...over });
const service = (over) => ({ id: 's', name: 'S', type: 'service', launchLabel: 'x', ...over });

test('parses launchctl, lsof, ps and top output', () => {
  const jobs = S.parseLaunchctl('PID\tStatus\tLabel\n512\t0\tcom.example.a\n-\t78\tcom.example.b\n');
  assert.deepEqual([...jobs], [['com.example.a', { pid: 512, exit: 0 }], ['com.example.b', { pid: null, exit: 78 }]]);
  assert.deepEqual([...S.parseLsofPorts('node 1 me 20u IPv4 0x0 0t0 TCP 127.0.0.1:4100 (LISTEN)\nnode 1 me 21u IPv6 0x0 0t0 TCP [::1]:4200 (LISTEN)\nx TCP 1.1.1.1:99->2.2.2.2:443 (ESTABLISHED)')], [4100, 4200]);
  assert.deepEqual(S.parsePs('  512 02-03:04:05   1,5  20480\nbad line').get(512), { etime: '02-03:04:05', cpu: 1.5, rssKb: 20480 });
  const top = 'CPU usage: 50.0% user, 50.0% sys, 0.0% idle\nPhysMem: 1G used (1G wired), 7G unused.\nCPU usage: 10.0% user, 5.5% sys, 84.5% idle\nPhysMem: 12G used (2G wired, 1G compressor), 4096M unused.';
  assert.deepEqual(S.parseTop(top, 16 * 1024 ** 3), { cpu: 16, ramUsed: 12, ramTotal: 16 });
  assert.deepEqual(S.parseTop(''), { cpu: null, ramUsed: null, ramTotal: null });
});

test('formats process time', () => {
  assert.equal(S.fmtEtime('02-03:04:05'), '2d 3h');
  assert.equal(S.fmtEtime('03:04:05'), '3h 4m');
  assert.equal(S.fmtEtime('04:05'), '4m');
  assert.equal(S.fmtEtime('?'), '');
});

test('reads the first number of a metric', () => {
  const cases = { '1,284 papers · 37 today': 1284, '3.5 GB': 3.5, '12 000 rows': 12000, '-4': -4, 'temp 2026 10': 2026, none: null, '1,2': 1 };
  for (const [text, n] of Object.entries(cases)) assert.equal(S.metricNumber(text), n, text);
});

test('service states', () => {
  const up = sys({ jobs: new Map([['x', { pid: 5, exit: 0 }]]), procs: new Map([[5, { etime: '04:05', cpu: 2, rssKb: 2048 }]]), ports: new Set([80]) });
  const st = S.baseStatus(service({ port: 80 }), up);
  assert.deepEqual([st.state, st.cpu, st.rssMb, st.uptime], ['running', 2, 2, '4m']);
  assert.equal(S.baseStatus(service({ port: 81 }), up).state, 'degraded');
  assert.equal(S.baseStatus(service(), sys()).state, 'stopped');
  assert.deepEqual(S.baseStatus(service(), sys({ jobs: new Map([['x', { pid: null, exit: 1 }]]) })).detail, ['exited with code 1']);
  assert.equal(S.baseStatus(service({ launchLabel: undefined, port: 80 }), up).state, 'running');
  assert.equal(S.baseStatus(service({ launchLabel: undefined }), up).state, 'idle');
});

test('scheduled jobs sleep between runs and complain when late or failed', () => {
  const a = service({ schedule: 'periodic', expectHours: 24 });
  const jobs = (exit) => sys({ jobs: new Map([['x', { pid: null, exit }]]) });
  assert.equal(S.baseStatus(a, jobs(0), { lastRun: NOW - 5 * HOUR }, NOW).state, 'sleeping');
  assert.equal(S.baseStatus(a, jobs(0), {}, NOW).state, 'sleeping');
  assert.equal(S.baseStatus(a, jobs(0), { lastRun: NOW - 30 * HOUR }, NOW).state, 'degraded');
  assert.equal(S.baseStatus(a, jobs(1), { lastRun: NOW }, NOW).state, 'degraded');
  assert.equal(S.baseStatus(a, sys(), {}, NOW).state, 'stopped');
});

test('transitions', () => {
  assert.equal(S.transitionKind('running', 'stopped'), 'down');
  assert.equal(S.transitionKind('down', 'live'), 'up');
  assert.equal(S.transitionKind('stopped', 'degraded'), null);
  assert.equal(S.transitionKind('idle', 'stopped'), null);
});
