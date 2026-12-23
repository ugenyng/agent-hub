'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { RegistryStore, cleanAgent, cleanRegistry, flatten } = require('../../src/main/registry');

const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-test-'));
const agent = (over) => ({ id: 'a', name: 'A', type: 'service', ...over });

test('the example registry is valid and has no warnings', () => {
  const raw = JSON.parse(fs.readFileSync(path.join(__dirname, '../../examples/registry.example.json'), 'utf8'));
  const { registry, warnings } = cleanRegistry(raw);
  assert.deepEqual(warnings, []);
  assert.equal(flatten(registry).length, 10);
});

test('dangerous or wrong fields are dropped with a warning', () => {
  const cases = {
    url: ['javascript:alert(1)', 'file:///etc/passwd', 42],
    port: [0, 70000, '80'],
    launchLabel: ['com.apple.Finder', '../x', 'a b', '-k'],
    metric: [{ type: 'sqlite', db: '/x.db', query: 'DROP TABLE t' }, { type: 'cmd', cmd: '' }, { type: 'other' }, []],
    run: [['rm'], 'echo ok\u202e hidden'],
    dependsOn: ['x'],
    schedule: ['daily']
  };
  for (const [key, values] of Object.entries(cases)) {
    for (const value of values) {
      const r = cleanAgent(agent({ [key]: value }));
      assert.ok(!(key in r.agent), `${key}=${JSON.stringify(value)} must be dropped`);
      assert.equal(r.warnings.length, 1);
    }
  }
});

test('an agent without a usable id or name is an error', () => {
  for (const bad of [{ id: '../x' }, { id: '' }, { id: 5 }, { name: ' ' }]) assert.ok(cleanAgent(agent(bad)).error);
});

test('a missing file is an empty registry, a broken file is reported and never overwritten', () => {
  const dir = tmp();
  const store = new RegistryStore(dir);
  assert.deepEqual(store.load(), { groups: [], warnings: [] });
  fs.writeFileSync(store.file, '{ "groups": [ oops');
  assert.match(store.load().error, /not valid/);
  assert.throws(() => store.upsert({ agent: agent() }), /fix it first/);
  assert.equal(fs.readFileSync(store.file, 'utf8'), '{ "groups": [ oops');
});

test('add, edit, rename, move and remove', () => {
  const store = new RegistryStore(tmp());
  store.upsert({ agent: agent(), groupTitle: 'One' });
  store.upsert({ agent: agent({ id: 'b', name: 'B', dependsOn: ['a'], custom: 7 }), groupTitle: 'One' });
  assert.throws(() => store.upsert({ agent: agent(), groupTitle: 'One' }), /already used/);

  store.upsert({ agent: agent({ id: 'a2', name: 'A two' }), groupTitle: 'One', originalId: 'a' });
  let list = flatten(store.load());
  assert.deepEqual(list.map((x) => x.id), ['a2', 'b'], 'keeps its position');
  assert.deepEqual(list[1].dependsOn, ['a2'], 'links follow the new id');
  assert.equal(list[1].custom, 7, 'unknown fields survive');

  const moved = store.upsert({ agent: list[0], groupTitle: 'Two', originalId: 'a2' });
  assert.deepEqual(moved.groups.map((g) => g.title), ['One', 'Two']);
  assert.deepEqual(store.remove('b').groups.map((g) => g.title), ['Two']);
});

test('files are private and backups are limited to ten', () => {
  const store = new RegistryStore(tmp());
  for (let i = 0; i < 14; i++) store.upsert({ agent: agent({ id: `n${i}` }), groupTitle: 'G' });
  assert.equal(fs.statSync(store.file).mode & 0o777, 0o600);
  const backups = fs.readdirSync(store.backupDir);
  assert.ok(backups.length > 1 && backups.length <= 10);
  assert.equal(fs.statSync(path.join(store.backupDir, backups[0])).mode & 0o777, 0o600);
});
