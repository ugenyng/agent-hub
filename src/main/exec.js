'use strict';
// Every subprocess goes through here. Programs are called by absolute path with an
// argument array, so nothing from the registry is ever pasted into a shell string.
// The one deliberate exception is runShell(), used only for commands the user approved.
const { execFile } = require('child_process');

const BIN = Object.freeze({
  launchctl: '/bin/launchctl',
  lsof: '/usr/sbin/lsof',
  ps: '/bin/ps',
  top: '/usr/bin/top',
  plutil: '/usr/bin/plutil',
  sqlite3: '/usr/bin/sqlite3',
  osascript: '/usr/bin/osascript',
  sh: '/bin/sh'
});

function run(file, args = [], { timeout = 6000, env } = {}) {
  return new Promise((resolve) => {
    execFile(file, args, {
      timeout,
      maxBuffer: 4 * 1024 * 1024,
      // C locale: some locales print "1,5" instead of "1.5", which breaks the parsers.
      env: { ...process.env, LC_ALL: 'C', LANG: 'C', ...env }
    }, (err, stdout, stderr) => {
      resolve({ err: err || null, stdout: String(stdout || ''), stderr: String(stderr || '') });
    });
  });
}

// Apps started from Finder get a bare PATH, so add the usual Homebrew folders.
function userPath(current = process.env.PATH || '') {
  const parts = ['/opt/homebrew/bin', '/usr/local/bin', ...current.split(':'), '/usr/bin', '/bin', '/usr/sbin', '/sbin'];
  return [...new Set(parts.filter(Boolean))].join(':');
}

function runShell(command, { timeout = 5000 } = {}) {
  return run(BIN.sh, ['-c', command], {
    timeout,
    env: { PATH: userPath(), LC_ALL: 'en_US.UTF-8', LANG: 'en_US.UTF-8' }
  });
}

module.exports = { BIN, run, runShell, userPath };
