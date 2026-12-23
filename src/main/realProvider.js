'use strict';
// Reads the real state of this Mac. The demo mode swaps this object for demo.js.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BIN, run } = require('./exec');
const { expandHome } = require('./paths');
const { parseLaunchctl, parseLsofPorts, parsePs, parseTop, baseStatus } = require('./status');
const { urlUp, readMetric, tailFile } = require('./probes');
const { createLaunchd } = require('./launchd');

function facts(a) {
  const f = {};
  if (a.folder) f.folderExists = fs.existsSync(expandHome(a.folder));
  if (a.schedule === 'periodic' && a.log) {
    try { f.lastRun = fs.statSync(expandHome(a.log)).mtimeMs; } catch { /* no log yet */ }
  }
  return f;
}

function createRealProvider({ trust }) {
  const launchd = createLaunchd();
  const lastMetric = new Map(); // last good value, shown as stale when a source is silent

  async function snapshot() {
    const [jobs, ports, procs] = await Promise.all([
      run(BIN.launchctl, ['list']),
      run(BIN.lsof, ['-nP', '-iTCP', '-sTCP:LISTEN']),
      run(BIN.ps, ['-Ao', 'pid=,etime=,pcpu=,rss='])
    ]);
    if (jobs.err) throw new Error('launchctl did not answer');
    return { jobs: parseLaunchctl(jobs.stdout), ports: parseLsofPorts(ports.stdout), procs: parsePs(procs.stdout) };
  }

  async function addUrl(a, st) {
    const r = await urlUp(a.url, { allowSelfSigned: a.allowSelfSigned === true });
    if (a.type === 'web') {
      st.state = r.up ? 'live' : 'down';
      st.detail = [r.up ? 'the site answers' : `the site does not answer (${r.why})`];
    } else if (!r.up) {
      st.detail.push(`URL: ${r.why}`);
    }
  }

  async function addMetric(a, st) {
    if (a.metric.type === 'cmd' && !trust.isApproved(a.id, 'metric', a.metric.cmd)) {
      st.metricNeedsApproval = true;
      return;
    }
    const key = `${a.id}\n${JSON.stringify(a.metric)}`;
    const v = await readMetric(a.metric);
    if (v) { st.metric = v; lastMetric.set(key, v); }
    else if (lastMetric.has(key)) { st.metric = lastMetric.get(key); st.stale = true; }
    else st.metricFailed = true;
  }

  return {
    demo: false,

    async statuses(agents) {
      const sys = await snapshot();
      const map = {};
      await Promise.all(agents.map(async (a) => {
        const st = map[a.id] = baseStatus(a, sys, facts(a));
        await Promise.all([a.url && addUrl(a, st), a.metric && addMetric(a, st)]);
      }));
      return map;
    },

    async hostLoad() {
      const r = await run(BIN.top, ['-l', '2', '-n', '0'], { timeout: 8000 });
      return r.err ? null : parseTop(r.stdout, os.totalmem());
    },

    control: (a, action) => launchd.control(a, action),

    async readLog(a) {
      const file = expandHome(a.log);
      if (!path.isAbsolute(file)) return { ok: false, msg: 'the log path must be absolute' };
      try { return { ok: true, log: tailFile(file) }; }
      catch (e) { return { ok: false, msg: e.code === 'ENOENT' ? 'the log file does not exist yet' : e.message }; }
    },

    // launchd jobs that are not in the registry yet
    async scan(known) {
      const jobs = parseLaunchctl((await run(BIN.launchctl, ['list'])).stdout);
      const dir = path.join(os.homedir(), 'Library', 'LaunchAgents');
      let names = [];
      try { names = fs.readdirSync(dir).filter((n) => /^[^.].*\.plist$/.test(n)); } catch { /* no such folder */ }
      const found = [];
      await Promise.all(names.map(async (name) => {
        const r = await run(BIN.plutil, ['-convert', 'json', '-o', '-', path.join(dir, name)], { timeout: 4000 });
        let d = {};
        try { d = JSON.parse(r.stdout) || {}; } catch { /* a plist without a JSON form: use the file name */ }
        const label = typeof d.Label === 'string' ? d.Label : name.slice(0, -6);
        if (known.has(label) || !/^[A-Za-z0-9][\w.-]*$/.test(label) || /^com\.apple\./i.test(label)) return;
        const text = (v) => (typeof v === 'string' ? v : '');
        found.push({
          label,
          plist: name === `${label}.plist` ? '' : `~/Library/LaunchAgents/${name}`,
          running: !!(jobs.get(label) || {}).pid,
          // Only the program is sent on: arguments may contain tokens.
          program: text(d.Program) || (Array.isArray(d.ProgramArguments) ? text(d.ProgramArguments[0]) : ''),
          workingDir: text(d.WorkingDirectory),
          log: text(d.StandardOutPath) || text(d.StandardErrorPath),
          periodic: !d.KeepAlive && !!(d.StartInterval || d.StartCalendarInterval)
        });
      }));
      return found.sort((x, y) => x.label.localeCompare(y.label));
    }
  };
}

module.exports = { createRealProvider };
