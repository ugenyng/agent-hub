'use strict';
const fs = require('fs');
const path = require('path');

// Write to a temporary file, then rename: a crash can never leave half a file behind.
// Mode 0600: these files may hold tokens, paths and logins, only the owner reads them.
function writeAtomic(file, text) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, text, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, file);
}

function readJson(file, fallback) {
  try { return JSON.parse(fs.readFileSync(file, 'utf8')); } catch { return fallback; }
}

module.exports = { writeAtomic, readJson };
