'use strict';
// Probes and launchd calls. Uses temporary files and a local server, no outside network.
const test = require('node:test');
const assert = require('node:assert/strict');
const { execFileSync } = require('child_process');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const { urlUp, readMetric, tailFile } = require('../../src/main/probes');
const { createLaunchd, plistPath } = require('../../src/main/launchd');
const { expandHome } = require('../../src/main/paths');
const { TrustStore } = require('../../src/main/trust');
const { createRealProvider } = require('../../src/main/realProvider');

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-test-'));
const file = (name) => path.join(dir, name);

test('web ping: 401 is alive, 502 is not, a closed port is explained', async (t) => {
  let code = 401;
  const server = http.createServer((_q, r) => { r.statusCode = code; r.end('x'); });
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => server.close());
  const url = `http://127.0.0.1:${server.address().port}/`;
  assert.equal((await urlUp(url)).up, true);
  code = 502;
  assert.equal((await urlUp(url)).up, false);
  server.close();
  assert.equal((await urlUp(url)).why, 'connection refused');
});

test('web ping gives up in time', async (t) => {
  const server = http.createServer(() => {});
  await new Promise((ok) => server.listen(0, '127.0.0.1', ok));
  t.after(() => { server.closeAllConnections(); server.close(); });
  assert.equal((await urlUp(`http://127.0.0.1:${server.address().port}/`, { timeout: 150 })).why, 'no answer in time');
});

test('sqlite metrics read, and cannot write or touch files', async () => {
  const db = file('m.db');
  execFileSync('/usr/bin/sqlite3', [db, 'CREATE TABLE t(x); INSERT INTO t VALUES (1),(2);']);
  const q = (query) => readMetric({ type: 'sqlite', db, query });
  assert.equal(await q("SELECT count(*) || ' rows' FROM t"), '2 rows');
  assert.equal(await q(`SELECT writefile('${file('leak')}', 'x')`), null);
  await q('SELECT 1; DELETE FROM t');
  await q(`SELECT 1;\n.shell touch ${file('leak')}`);
  assert.equal(await q('SELECT count(*) FROM t'), '2');
  assert.equal(fs.existsSync(file('leak')), false);
  assert.equal(await readMetric({ type: 'sqlite', db: file('none.db'), query: 'SELECT 1' }), null);
  assert.equal(fs.existsSync(file('none.db')), false);
});

test('an unapproved metric command never runs, an edited one asks again', async () => {
  const trust = new TrustStore(file('trust.json'));
  const provider = createRealProvider({ trust });
  const mark = file('ran');
  const agent = (cmd) => ({ id: 'a', name: 'A', type: 'app', metric: { type: 'cmd', cmd } });
  const cmd = `touch '${mark}'; echo 7 items`;
  assert.equal((await provider.statuses([agent(cmd)])).a.metricNeedsApproval, true);
  assert.equal(fs.existsSync(mark), false);
  trust.approve('a', 'metric', cmd);
  assert.equal((await provider.statuses([agent(cmd)])).a.metric, '7 items');
  assert.equal((await provider.statuses([agent(`${cmd} `)])).a.metricNeedsApproval, true);
  assert.equal(new TrustStore(file('trust.json')).isApproved('a', 'metric', cmd), true, 'remembered on disk');
  assert.equal(trust.isApproved('a', 'run', cmd), false, 'approval is per purpose');
  assert.equal(trust.isApproved('b', 'metric', cmd), false, 'approval is per agent');
});

test('the log tail is short, clean and starts on a full line', () => {
  fs.writeFileSync(file('big.log'), Array.from({ length: 5000 }, (_, i) => `\u001b[32mline ${i}\u001b[0m`).join('\n') + '\n');
  const lines = tailFile(file('big.log')).split('\n');
  assert.equal(lines.length, 200);
  assert.equal(lines.at(-1), 'line 4999');
  assert.match(tailFile(file('big.log'), { maxBytes: 100 }), /^line \d+/);
  assert.throws(() => tailFile(dir));
});

test('home folder', () => {
  assert.equal(expandHome('~/x', '/Users/me'), '/Users/me/x');
  assert.equal(expandHome('~other/x', '/Users/me'), '~other/x');
});

test('plists are loaded only from the standard folders', () => {
  const at = (plist) => plistPath({ launchLabel: 'com.example.a', plist }, '/Users/me');
  assert.equal(at(), '/Users/me/Library/LaunchAgents/com.example.a.plist');
  for (const bad of ['/tmp/a.plist', '~/Library/LaunchAgents/../../Downloads/a.plist', '~/Library/LaunchAgents/a.sh']) assert.equal(at(bad), null);
});

test('launchctl calls', async () => {
  const calls = [];
  const make = (isLoaded) => createLaunchd({
    home: '/Users/me', exists: () => true,
    exec: async (_bin, args) => { calls.push(args[0] + (args[1] === '-k' ? ' -k' : '')); return { err: args[0] === 'print' && !isLoaded ? new Error('x') : null, stdout: '', stderr: '' }; }
  });
  const a = { launchLabel: 'com.example.a' };
  await make(true).control(a, 'restart');
  await make(false).control(a, 'start');
  await make(true).control(a, 'stop');
  assert.deepEqual(calls, ['print', 'kickstart -k', 'print', 'bootstrap', 'kickstart', 'bootout']);
  assert.equal((await make(true).control({}, 'stop')).ok, false);
});

// Starts a real, harmless launchd job (`sleep`) from a temporary folder and removes it.
test('a real launchd job', { skip: process.env.AGENT_HUB_LAUNCHD_TEST !== '1' && 'set AGENT_HUB_LAUNCHD_TEST=1' }, async (t) => {
  const label = `io.github.ugenyng.agent-hub.test-${process.pid}`;
  const agents = path.join(dir, 'Library', 'LaunchAgents');
  fs.mkdirSync(agents, { recursive: true });
  fs.writeFileSync(path.join(agents, `${label}.plist`), `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>${label}</string><key>KeepAlive</key><true/>
<key>ProgramArguments</key><array><string>/bin/sleep</string><string>300</string></array></dict></plist>`);
  const a = { id: 'a', name: 'A', type: 'service', launchLabel: label };
  const launchd = createLaunchd({ home: dir });
  const provider = createRealProvider({ trust: new TrustStore(file('t2.json')) });
  t.after(() => launchd.control(a, 'stop'));
  const state = async (want) => {
    for (let i = 0; i < 30; i++) {
      const st = (await provider.statuses([a])).a;
      if (st.state === want) return st;
      await new Promise((ok) => setTimeout(ok, 200));
    }
    assert.fail(`never became ${want}`);
  };
  assert.deepEqual(await launchd.control(a, 'start'), { ok: true, msg: 'Started' });
  assert.ok(Number.isFinite((await state('running')).rssMb));
  assert.equal((await launchd.control(a, 'restart')).ok, true);
  await state('running');
  assert.equal((await launchd.control(a, 'stop')).ok, true);
  await state('stopped');
  assert.equal((await launchd.control(a, 'stop')).ok, true, 'stopping twice is fine');
});
