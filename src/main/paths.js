'use strict';
const os = require('os');
const path = require('path');

// "~/logs/app.log" -> "/Users/you/logs/app.log". The registry keeps the short form.
function expandHome(p, home = os.homedir()) {
  if (typeof p !== 'string' || !p) return p;
  if (p === '~') return home;
  if (p.startsWith('~/')) return path.join(home, p.slice(2));
  return p;
}

module.exports = { expandHome };
