'use strict';
const fs = require('fs');
const path = require('path');
const { writeAtomic } = require('./store');

const TYPES = ['service', 'web', 'script', 'app', 'extension'];
const ID_RE = /^[A-Za-z0-9][\w.-]{0,63}$/;
const LABEL_RE = /^[A-Za-z0-9][\w.-]{0,199}$/;
const TEXT_FIELDS = ['subtitle', 'emoji', 'folder', 'log', 'run', 'auth', 'notes', 'plist'];
const BACKUPS_KEPT = 10;
// Invisible characters could make a command look different in the approval dialog.
const HIDDEN_RE = /[\u0000-\u0008\u000b-\u001f\u007f\u200b-\u200f\u202a-\u202e\u2066-\u2069]/;

function isHttpUrl(value) {
  try { return ['http:', 'https:'].includes(new URL(value).protocol); } catch { return false; }
}

// Returns { metric } or { error }.
function cleanMetric(m) {
  if (!m || typeof m !== 'object' || Array.isArray(m)) return { error: 'metric must be an object' };
  if (m.type === 'sqlite') {
    if (typeof m.db !== 'string' || !m.db) return { error: 'metric.db is required' };
    if (typeof m.query !== 'string' || !/^\s*(select|with)\b/i.test(m.query)) {
      return { error: 'metric.query must start with SELECT or WITH' };
    }
    return { metric: { ...m } };
  }
  if (m.type === 'cmd') {
    if (typeof m.cmd !== 'string' || !m.cmd.trim()) return { error: 'metric.cmd is required' };
    if (HIDDEN_RE.test(m.cmd)) return { error: 'metric.cmd contains hidden characters' };
    return { metric: { ...m } };
  }
  return { error: 'metric.type must be "sqlite" or "cmd"' };
}

// Check one agent. Bad optional fields are dropped with a warning; a missing id or name
// is an error, because the agent cannot be shown without them. Unknown fields are kept.
function cleanAgent(raw) {
  const warnings = [];
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return { error: 'an agent must be an object' };
  const a = { ...raw };
  delete a.__group;
  if (typeof a.id !== 'string' || !ID_RE.test(a.id)) {
    return { error: `bad id ${JSON.stringify(a.id)}: use latin letters, digits, ".", "_" and "-"` };
  }
  if (typeof a.name !== 'string' || !a.name.trim()) return { error: `${a.id}: name is required` };
  a.name = a.name.trim();
  const drop = (key, why) => { warnings.push(`${a.id}: ${key} ignored, ${why}`); delete a[key]; };

  if (!TYPES.includes(a.type)) {
    if (a.type !== undefined) warnings.push(`${a.id}: unknown type, using "script"`);
    a.type = 'script';
  }
  for (const key of TEXT_FIELDS) if (key in a && typeof a[key] !== 'string') drop(key, 'it must be text');
  if ('run' in a && HIDDEN_RE.test(a.run)) drop('run', 'it contains hidden characters');
  if ('url' in a && !isHttpUrl(a.url)) drop('url', 'only http and https links are allowed');
  if ('port' in a && !(Number.isInteger(a.port) && a.port >= 1 && a.port <= 65535)) drop('port', 'it must be 1 to 65535');
  if ('launchLabel' in a) {
    if (typeof a.launchLabel !== 'string' || !LABEL_RE.test(a.launchLabel)) drop('launchLabel', 'it is not a valid launchd label');
    else if (/^com\.apple\./i.test(a.launchLabel)) drop('launchLabel', 'macOS system services cannot be managed');
  }
  if ('schedule' in a && a.schedule !== 'periodic') drop('schedule', 'the only supported value is "periodic"');
  for (const key of ['expectHours', 'metricStallHours']) {
    if (key in a && !(Number.isFinite(a[key]) && a[key] > 0)) drop(key, 'it must be a positive number');
  }
  if ('dependsOn' in a) {
    if (!Array.isArray(a.dependsOn)) drop('dependsOn', 'it must be a list of ids');
    else a.dependsOn = a.dependsOn.filter((x) => typeof x === 'string' && x !== a.id);
  }
  if ('metric' in a) {
    const r = cleanMetric(a.metric);
    if (r.error) drop('metric', r.error); else a.metric = r.metric;
  }
  for (const key of ['autoheal', 'allowSelfSigned']) if (key in a && typeof a[key] !== 'boolean') drop(key, 'it must be true or false');
  return { agent: a, warnings };
}

function cleanRegistry(raw) {
  if (!raw || typeof raw !== 'object' || !Array.isArray(raw.groups)) {
    throw new Error('the file must contain a "groups" list');
  }
  const warnings = [];
  const seen = new Set();
  const groups = [];
  raw.groups.forEach((g, i) => {
    if (!g || typeof g !== 'object') { warnings.push(`group ${i + 1} ignored: it must be an object`); return; }
    const title = typeof g.title === 'string' && g.title.trim() ? g.title.trim() : `Group ${i + 1}`;
    const agents = [];
    for (const rawAgent of Array.isArray(g.agents) ? g.agents : []) {
      const r = cleanAgent(rawAgent);
      if (r.error) { warnings.push(`agent skipped: ${r.error}`); continue; }
      if (seen.has(r.agent.id)) { warnings.push(`agent skipped: id "${r.agent.id}" is used twice`); continue; }
      seen.add(r.agent.id);
      warnings.push(...r.warnings);
      agents.push(r.agent);
    }
    groups.push({ ...g, title, agents });
  });
  return { registry: { ...raw, groups }, warnings };
}

function flatten(reg) { return (reg.groups || []).flatMap((g) => g.agents || []); }

class RegistryStore {
  constructor(dir) {
    this.file = path.join(dir, 'registry.json');
    this.backupDir = path.join(dir, 'registry-backups');
  }

  // Never throws. On a broken file returns an empty registry plus `error`.
  load() {
    let text;
    try { text = fs.readFileSync(this.file, 'utf8'); } catch (e) {
      if (e.code === 'ENOENT') return { groups: [], warnings: [] };
      return { groups: [], warnings: [], error: `Cannot read registry.json: ${e.message}` };
    }
    try {
      const { registry, warnings } = cleanRegistry(JSON.parse(text));
      return { ...registry, warnings };
    } catch (e) {
      return { groups: [], warnings: [], error: `registry.json is not valid: ${e.message}` };
    }
  }

  find(id) { return flatten(this.load()).find((a) => a.id === id) || null; }

  // Edits start from the raw file, so entries we skipped or trimmed are not lost.
  // A broken file is refused: saving over it would erase everything in it.
  #raw() {
    if (!fs.existsSync(this.file)) return { groups: [] };
    let raw;
    try { raw = JSON.parse(fs.readFileSync(this.file, 'utf8')); } catch (e) {
      throw new Error(`registry.json is broken, fix it first: ${e.message}`);
    }
    if (!raw || !Array.isArray(raw.groups)) throw new Error('registry.json has no "groups" list, fix it first');
    for (const g of raw.groups) if (g && !Array.isArray(g.agents)) g.agents = [];
    raw.groups = raw.groups.filter(Boolean);
    return raw;
  }

  #save(raw) {
    this.#backup();
    writeAtomic(this.file, JSON.stringify(raw, null, 2) + '\n');
    return this.load();
  }

  #backup() {
    try {
      if (!fs.existsSync(this.file)) return;
      fs.mkdirSync(this.backupDir, { recursive: true, mode: 0o700 });
      const stamp = new Date().toISOString().replace(/[:.]/g, '-');
      const target = path.join(this.backupDir, `registry-${stamp}.json`);
      fs.copyFileSync(this.file, target);
      fs.chmodSync(target, 0o600);
      const old = fs.readdirSync(this.backupDir).filter((f) => /^registry-.*\.json$/.test(f)).sort();
      for (const f of old.slice(0, -BACKUPS_KEPT)) fs.unlinkSync(path.join(this.backupDir, f));
    } catch (e) { console.error('registry backup failed:', e.message); }
  }

  upsert({ agent, groupTitle, originalId }) {
    const r = cleanAgent(agent);
    if (r.error) throw new Error(r.error);
    if (r.warnings.length) throw new Error(r.warnings[0].replace(' ignored,', ':'));
    const raw = this.#raw();
    const title = String(groupTitle || '').trim() || (raw.groups[0] && raw.groups[0].title) || 'My agents';
    const targetId = originalId || r.agent.id;
    if (r.agent.id !== originalId && raw.groups.some((g) => g.agents.some((a) => a && a.id === r.agent.id))) {
      throw new Error(`the id "${r.agent.id}" is already used`);
    }
    let from = null, index = -1;
    for (const g of raw.groups) {
      const i = g.agents.findIndex((a) => a && a.id === targetId);
      if (i >= 0) { from = g; index = i; break; }
    }
    if (from && from.title === title) {
      from.agents[index] = r.agent;                       // edited in place, keeps its position
    } else {
      if (from) from.agents.splice(index, 1);
      let to = raw.groups.find((g) => g.title === title);
      if (!to) { to = { title, agents: [] }; raw.groups.push(to); }
      to.agents.push(r.agent);
      if (from && !from.agents.length) raw.groups = raw.groups.filter((g) => g !== from);
    }
    // other agents that depend on a renamed one should follow it
    if (originalId && originalId !== r.agent.id) {
      for (const g of raw.groups) for (const a of g.agents) {
        if (a && Array.isArray(a.dependsOn)) a.dependsOn = a.dependsOn.map((x) => (x === originalId ? r.agent.id : x));
      }
    }
    return this.#save(raw);
  }

  remove(id) {
    const raw = this.#raw();
    for (const g of raw.groups) g.agents = g.agents.filter((a) => !a || a.id !== id);
    raw.groups = raw.groups.filter((g) => g.agents.length);
    return this.#save(raw);
  }

  // Make sure there is a file to show in Finder or open in an editor.
  ensureFile() {
    if (!fs.existsSync(this.file)) writeAtomic(this.file, JSON.stringify({ groups: [] }, null, 2) + '\n');
    return this.file;
  }
}

module.exports = { TYPES, RegistryStore, cleanAgent, cleanRegistry, cleanMetric, flatten, isHttpUrl };
