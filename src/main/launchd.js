'use strict';
// Start, stop and restart launchd user services with the current launchctl commands.
// The legacy `launchctl stop` is useless for KeepAlive jobs: launchd respawns them at once.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { BIN, run } = require('./exec');
const { expandHome } = require('./paths');

const uid = process.getuid ? process.getuid() : 501;
// launchd gives a process 20 s to exit and waits 10 s between two starts, so be patient.
const SLOW = { timeout: 35000 };
const target = (label) => `gui/${uid}/${label}`;

// Only plists from the standard folders are loaded, so a registry entry cannot make
// Agent Hub load a launchd job from Downloads or a temporary folder.
function plistPath(a, home = os.homedir()) {
  const agentsDir = path.join(home, 'Library', 'LaunchAgents');
  const file = path.resolve(a.plist ? expandHome(a.plist, home) : path.join(agentsDir, `${a.launchLabel}.plist`));
  const ok = [agentsDir, '/Library/LaunchAgents'].includes(path.dirname(file)) && file.endsWith('.plist');
  return ok ? file : null;
}

function reason(r, fallback) { return r.stderr.trim().split('\n')[0] || fallback; }

function createLaunchd({ exec = run, exists = fs.existsSync, home = os.homedir() } = {}) {
  const loaded = async (label) => !(await exec(BIN.launchctl, ['print', target(label)], { timeout: 5000 })).err;

  async function bootstrap(a) {
    const file = plistPath(a, home);
    if (!file) return { ok: false, msg: 'the plist must be in ~/Library/LaunchAgents or /Library/LaunchAgents' };
    if (!exists(file)) return { ok: false, msg: `plist not found: ${file}` };
    const r = await exec(BIN.launchctl, ['bootstrap', `gui/${uid}`, file], SLOW);
    if (r.err) return { ok: false, msg: reason(r, 'launchctl bootstrap failed') };
    // jobs without RunAtLoad are only loaded by bootstrap, so kick them as well
    await exec(BIN.launchctl, ['kickstart', target(a.launchLabel)], SLOW);
    return { ok: true, msg: 'Started' };
  }

  async function control(a, action) {
    if (!a.launchLabel) return { ok: false, msg: 'this agent has no launchd label' };
    if (action === 'stop') {
      const r = await exec(BIN.launchctl, ['bootout', target(a.launchLabel)], SLOW);
      if (r.err && !/no such process|could not find|not find/i.test(r.stderr)) return { ok: false, msg: reason(r, 'could not stop') };
      return { ok: true, msg: 'Stopped' };
    }
    if (action !== 'start' && action !== 'restart') return { ok: false, msg: 'unknown action' };
    if (!(await loaded(a.launchLabel))) return bootstrap(a);
    const args = action === 'restart' ? ['kickstart', '-k', target(a.launchLabel)] : ['kickstart', target(a.launchLabel)];
    const r = await exec(BIN.launchctl, args, SLOW);
    if (r.err) return { ok: false, msg: reason(r, `could not ${action}`) };
    return { ok: true, msg: action === 'restart' ? 'Restarted' : 'Started' };
  }

  return { control };
}

module.exports = { createLaunchd, plistPath };
