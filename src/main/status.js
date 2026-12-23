'use strict';
// Pure functions: text from macOS tools in, plain data out. No processes, easy to test.

const DOWN = new Set(['stopped', 'down', 'degraded']);
// "sleeping" is a scheduled job between two runs: healthy.
const UP = new Set(['running', 'live', 'sleeping']);

function parseLaunchctl(text) {
  const jobs = new Map(); // label -> { pid: number|null, exit: number|null }
  for (const line of text.split('\n')) {
    const cols = line.split('\t');
    if (cols.length < 3) continue;
    const label = cols[2].trim();
    if (!label || label === 'Label') continue;
    const pid = parseInt(cols[0], 10);
    const exit = parseInt(cols[1], 10);
    jobs.set(label, { pid: Number.isFinite(pid) ? pid : null, exit: Number.isFinite(exit) ? exit : null });
  }
  return jobs;
}

function parseLsofPorts(text) {
  const ports = new Set();
  for (const m of text.matchAll(/:(\d+)\s*\(LISTEN\)/g)) ports.add(Number(m[1]));
  return ports;
}

function parsePs(text) {
  const procs = new Map(); // pid -> { etime, cpu, rssKb }
  for (const line of text.split('\n')) {
    const m = line.trim().match(/^(\d+)\s+(\S+)\s+([\d.,]+)\s+(\d+)$/);
    if (m) procs.set(Number(m[1]), { etime: m[2], cpu: parseFloat(m[3].replace(',', '.')), rssKb: Number(m[4]) });
  }
  return procs;
}

// Host load from `top -l 2 -n 0`. The first sample has no CPU delta, so use the last one.
// `top` rounds the used memory to whole gigabytes, so it is counted from the unused part.
function parseTop(text, totalBytes) {
  const cpus = [...text.matchAll(/CPU usage:.*?([\d.]+)% idle/g)];
  const mems = [...text.matchAll(/PhysMem:\s*[\d.]+[KMGT] used.*?([\d.]+)([KMGT]) unused/g)];
  const gb = (v, unit) => parseFloat(v) * { K: 1 / 1048576, M: 1 / 1024, G: 1, T: 1024 }[unit];
  const cpu = cpus.length ? Math.max(0, Math.round(100 - parseFloat(cpus.at(-1)[1]))) : null;
  const mem = mems.at(-1);
  if (!mem) return { cpu, ramUsed: null, ramTotal: null };
  const total = totalBytes / 1024 ** 3;
  return { cpu, ramUsed: Math.max(0, total - gb(mem[1], mem[2])), ramTotal: total };
}

// ps elapsed time "dd-hh:mm:ss" | "hh:mm:ss" | "mm:ss" -> "2d 3h"
function fmtEtime(etime) {
  const m = String(etime).match(/^(?:(\d+)-)?(?:(\d+):)?(\d+):(\d+)$/);
  if (!m) return '';
  const [d, h, min] = [Number(m[1] || 0), Number(m[2] || 0), Number(m[3])];
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${min}m`;
  return `${min}m`;
}

function fmtDuration(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return `${m} min`;
  const h = Math.floor(m / 60);
  if (h < 48) return `${h}h ${m % 60}m`;
  return `${Math.floor(h / 24)}d ${h % 24}h`;
}

function fmtAgo(ms) {
  const m = Math.floor(ms / 60000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.floor(h / 24)}d ago`;
}

// First number in a metric string: "1,284 papers · 37 today" -> 1284, "3.5 GB" -> 3.5
function metricNumber(text) {
  if (text == null) return null;
  const m = String(text).match(/-?(?:\d{1,3}(?:[ ,\u00a0\u202f]\d{3})+(?!\d)|\d+)(?:\.\d+)?/);
  if (!m) return null;
  const n = parseFloat(m[0].replace(/[ ,\u00a0\u202f]/g, ''));
  return Number.isFinite(n) ? n : null;
}

function transitionKind(prev, cur) {
  if (UP.has(prev) && DOWN.has(cur)) return 'down';
  if (DOWN.has(prev) && UP.has(cur)) return 'up';
  return null;
}

// Status of one agent from a system snapshot. `facts` carries what needs the disk:
// { folderExists, lastRun }. Web pings and metrics are added later by the provider.
function baseStatus(a, sys, facts = {}, now = Date.now()) {
  const out = { id: a.id, state: 'idle', detail: [] };
  if (a.type === 'web') return out;
  if (a.type !== 'service') {
    if (!a.folder) { out.state = 'ready'; return out; }
    out.state = facts.folderExists ? 'ready' : 'missing';
    out.detail.push(facts.folderExists ? 'folder found' : 'folder not found');
    return out;
  }

  const job = a.launchLabel ? sys.jobs.get(a.launchLabel) : null;
  const pid = job ? job.pid : null;
  const proc = pid ? sys.procs.get(pid) : null;
  if (proc) {
    out.cpu = proc.cpu;
    out.rssMb = Math.round(proc.rssKb / 1024);
    out.uptime = fmtEtime(proc.etime);
  }

  if (a.schedule === 'periodic') {
    const last = facts.lastRun || null;
    const expect = a.expectHours || 26;
    if (last) out.lastRun = last;
    if (pid) {
      out.state = 'running';
      out.detail.push('running now');
    } else if (!job) {
      out.state = 'stopped';
      out.detail.push('not loaded in launchd');
    } else if (job.exit) {
      out.state = 'degraded';
      out.detail.push(`last run failed (code ${job.exit})`);
    } else if (last && now - last > expect * 3600000) {
      out.state = 'degraded';
      out.detail.push(`last run ${fmtAgo(now - last)}, expected every ${expect}h`);
    } else {
      out.state = 'sleeping';
      out.detail.push(last ? `on schedule, last run ${fmtAgo(now - last)}` : 'on schedule, waiting for the first run');
    }
    return out;
  }

  const portUp = a.port ? sys.ports.has(a.port) : null;
  if (!a.launchLabel) {
    // no launchd label: the port is the only sign of life
    if (portUp === null) { out.detail.push('add a launchd label or a port to monitor this service'); return out; }
    out.state = portUp ? 'running' : 'stopped';
    out.detail.push(`port ${a.port} ${portUp ? 'is listening' : 'is closed'}`);
    return out;
  }
  if (pid) {
    out.state = portUp === false ? 'degraded' : 'running';
    if (portUp !== null) out.detail.push(`port ${a.port} ${portUp ? 'is listening' : 'does not answer'}`);
  } else {
    out.state = 'stopped';
    out.detail.push(job ? (job.exit ? `exited with code ${job.exit}` : 'loaded, not running') : 'not loaded in launchd');
  }
  return out;
}

module.exports = {
  UP, DOWN, parseLaunchctl, parseLsofPorts, parsePs, parseTop, fmtEtime, fmtDuration, fmtAgo,
  metricNumber, transitionKind, baseStatus
};
