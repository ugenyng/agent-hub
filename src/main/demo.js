'use strict';
// Demo mode: invented agents with simulated numbers. It starts no processes, opens no
// sites and never touches launchd, so it is safe to click everything.
const { HOUR } = require('./history');

const PROFILE = {
  'news-scout': { cpu: 7, ram: 148, metric: (t) => `${fmt(18240 + t)} articles · ${212 + t} today`, upH: 76 },
  'inbox-triage': { cpu: 4, ram: 96, metric: (t) => `${Math.round(18 * wave(t, 3))} in queue`, upH: 29 },
  'reply-drafter': { cpu: 1, ram: 121, upH: 3, portDead: true },
  'vector-store': { cpu: 12, ram: 412, metric: (t) => `${fmt(96300 + t * 18)} vectors`, upH: 170 },
  'local-model': { cpu: 38, ram: 2360, metric: (t) => `${fmt(4120 + t * 3)} requests`, upH: 51 },
  'paper-reader': { metric: () => '312 papers' },
  'nightly-backup': { metric: () => '48.2 GB stored' }
};
const fmt = (n) => n.toLocaleString('en-US');
const wave = (i, k = 1) => 1 + 0.22 * Math.sin(i / 3.1 + k) + 0.1 * Math.sin(i * 1.7 + k * 2);

const systemLoad = (t) => ({ cpu: Math.round(24 * wave(t)), ramUsed: 10.6 + 0.4 * Math.sin(t / 5), ramTotal: 16 });

function createDemoProvider({ now = Date.now } = {}) {
  let tick = 0;
  const running = new Map(Object.keys(PROFILE).map((id) => [id, true]));
  const started = new Map(Object.entries(PROFILE).map(([id, p]) => [id, now() - p.upH * HOUR]));
  const fixed = new Set(); // services "repaired" by a restart

  const uptime = (id) => {
    const m = Math.max(0, Math.floor((now() - started.get(id)) / 60000));
    const d = Math.floor(m / 1440), h = Math.floor((m % 1440) / 60);
    return d ? `${d}d ${h}h` : h ? `${h}h ${m % 60}m` : `${m}m`;
  };

  function status(a, i) {
    const st = { id: a.id, state: 'idle', detail: [] };
    if (a.type === 'web') { st.state = 'live'; st.detail.push('the site answers'); return st; }
    if (a.type !== 'service') { st.state = 'ready'; st.detail.push('folder found'); return st; }
    if (a.schedule === 'periodic') {
      const hours = 5 + i;
      st.state = 'sleeping';
      st.lastRun = now() - hours * HOUR;
      st.detail.push(`on schedule, last run ${hours}h ago`);
      if (PROFILE[a.id]) st.metric = PROFILE[a.id].metric();
      return st;
    }
    const p = PROFILE[a.id];
    if (!p || !running.get(a.id)) { st.state = 'stopped'; st.detail.push('loaded, not running'); return st; }
    const dead = p.portDead && !fixed.has(a.id);
    st.state = dead ? 'degraded' : 'running';
    st.detail.push(`port ${a.port} ${dead ? 'does not answer' : 'is listening'}`);
    st.cpu = Math.round(p.cpu * wave(tick, i) * 10) / 10;
    st.rssMb = Math.round(p.ram * (1 + 0.03 * Math.sin(tick / 4 + i)));
    st.uptime = uptime(a.id);
    if (p.metric) st.metric = p.metric(tick);
    return st;
  }

  return {
    demo: true,
    // the system charts start with a filled line
    loadHistory: Array.from({ length: 24 }, (_, i) => systemLoad(i - 23)),
    async statuses(agents) {
      tick++;
      return Object.fromEntries(agents.map((a, i) => [a.id, status(a, i)]));
    },
    async hostLoad() { return systemLoad(tick); },
    async control(a, action) {
      running.set(a.id, action !== 'stop');
      if (action !== 'stop') { started.set(a.id, now()); fixed.add(a.id); }
      return { ok: true, msg: `${{ start: 'Started', stop: 'Stopped', restart: 'Restarted' }[action]} (demo)` };
    },
    async readLog(a) {
      const t = (min) => new Date(now() - min * 60000).toISOString().slice(11, 19);
      return { ok: true, log: [`${t(9)} INFO  ${a.name} started`, `${t(8)} INFO  configuration loaded`, `${t(5)} INFO  batch finished: 24 items in 1.8 s`, `${t(2)} WARN  one item skipped, no text`, `${t(1)} INFO  waiting for the next batch`].join('\n') };
    },
    async scan() { return []; }
  };
}

// A week of believable history, so the charts are not empty on the first screen.
function seedDemoHistory(history, agents, now = Date.now()) {
  const top = Math.floor(now / HOUR) * HOUR;
  agents.forEach((a, k) => {
    const p = PROFILE[a.id];
    const monitored = a.type === 'service' || a.type === 'web';
    if (monitored) {
      history.up[a.id] = Array.from({ length: 168 }, (_, i) => ({ h: top - (167 - i) * HOUR, total: 60, up: 60 }));
      if (a.id === 'reply-drafter') { history.up[a.id].at(-1).up = 38; history.up[a.id].at(-20).up = 41; }
      if (a.id === 'local-model') history.up[a.id].at(-50).up = 49;
    }
    if (!p) return;
    const hours = (f) => Array.from({ length: 168 }, (_, i) => ({ h: top - (167 - i) * HOUR, v: f(i) }));
    const recent = (f) => Array.from({ length: 24 }, (_, i) => f(i));
    if (p.cpu) {
      history.hourly.cpu[a.id] = hours((i) => Math.round(p.cpu * wave(i, k) * 10) / 10);
      history.hourly.ram[a.id] = hours((i) => Math.round(p.ram * (1 + 0.05 * Math.sin(i / 9 + k))));
      history.live.cpu[a.id] = recent((i) => Math.round(p.cpu * wave(i - 23, k) * 10) / 10);
      history.live.ram[a.id] = recent((i) => Math.round(p.ram * (1 + 0.03 * Math.sin(i / 4 + k))));
    }
    if (p.metric) {
      const num = (t) => parseFloat(p.metric(t).replace(/,/g, ''));
      const steps = recent((i) => 1 + ((i * i * 7) % 5) * (i % 3)); // uneven growth
      const left = (i) => steps.slice(i + 1).reduce((n, x) => n + x, 0);
      history.live.metric[a.id] = a.id === 'inbox-triage' ? recent((i) => Math.round(18 * wave(i - 23, k)))
        : recent((i) => (a.schedule ? Math.round((num(0) - Math.floor((23 - i) / 3) * num(0) * 0.012) * 10) / 10 : num(0) - left(i)));
      history.hourly.metric[a.id] = a.id === 'inbox-triage' ? hours((i) => Math.round(18 * wave(i, k)))
        : hours((i) => Math.round(num(0) * (0.86 + 0.14 * (i / 167))));
      history.changed[a.id] = { v: num(0), at: now - 90000 };
    }
  });
  const by = (id) => agents.find((a) => a.id === id);
  const add = (id, kind, state, minutes) => {
    const a = by(id);
    if (a) history.events.push({ id, name: a.name, emoji: a.emoji, kind, state, at: now - minutes * 60000 });
  };
  add('reply-drafter', 'down', 'stopped', 5300);
  add('reply-drafter', 'up', 'running', 5282);
  add('local-model', 'down', 'stopped', 2960);
  add('local-model', 'heal', 'stopped', 2959);
  add('local-model', 'up', 'running', 2957);
  add('news-scout', 'stall', 'running', 1500);
  add('reply-drafter', 'down', 'degraded', 21);
}

module.exports = { createDemoProvider, seedDemoHistory };
