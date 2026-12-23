'use strict';
// Small read-only checks: a web ping, a metric, the end of a log file.
const fs = require('fs');
const http = require('http');
const https = require('https');
const path = require('path');
const { BIN, run, runShell } = require('./exec');
const { expandHome } = require('./paths');

// Any answer below 500 means the site is up: a login page (401) is alive, a 502 is not.
function urlUp(url, { allowSelfSigned = false, timeout = 5000 } = {}) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (r) => { if (!done) { done = true; clearTimeout(timer); resolve(r); } };
    let req;
    const timer = setTimeout(() => { finish({ up: false, why: 'no answer in time' }); if (req) req.destroy(); }, timeout);
    try {
      const u = new URL(url);
      const lib = u.protocol === 'https:' ? https : http;
      req = lib.request(u, {
        method: 'GET', agent: false,
        headers: { 'User-Agent': 'agent-hub-monitor' },
        rejectUnauthorized: !allowSelfSigned
      }, (res) => {
        const code = res.statusCode;
        finish({ up: code < 500, code, why: `HTTP ${code}` });
        res.destroy(); // the headers are enough, do not download the page
      });
      req.on('error', (e) => {
        const cert = /CERT|SELF_SIGNED|UNABLE_TO_VERIFY|ALTNAME/i.test(e.code || '');
        finish({ up: false, why: cert ? 'the certificate is not trusted' : e.code === 'ECONNREFUSED' ? 'connection refused' : 'no answer' });
      });
      req.end();
    } catch { finish({ up: false, why: 'bad address' }); }
  });
}

const firstLine = (s) => s.trim().split('\n')[0].trim().slice(0, 120) || null;

// The caller must check that a "cmd" metric was approved before calling this.
async function readMetric(metric) {
  if (metric.type === 'sqlite') {
    const db = expandHome(metric.db);
    if (!path.isAbsolute(db) || !fs.existsSync(db)) return null;
    // -safe turns off dot commands, ATTACH and extensions; -readonly blocks any write
    const r = await run(BIN.sqlite3, ['-readonly', '-safe', db, metric.query], { timeout: 4000 });
    return r.err ? null : firstLine(r.stdout);
  }
  if (metric.type === 'cmd') {
    const r = await runShell(metric.cmd, { timeout: 5000 });
    return r.err ? null : firstLine(r.stdout);
  }
  return null;
}

function tailFile(file, { maxBytes = 64 * 1024, maxLines = 200 } = {}) {
  const st = fs.statSync(file);
  if (!st.isFile()) throw new Error('this is not a regular file');
  const size = Math.min(st.size, maxBytes);
  const buf = Buffer.alloc(size);
  const fd = fs.openSync(file, 'r');
  try { fs.readSync(fd, buf, 0, size, st.size - size); } finally { fs.closeSync(fd); }
  let lines = buf.toString('utf8').replace(/\u001b\[[0-9;]*[A-Za-z]/g, '').replace(/\n$/, '').split('\n');
  if (st.size > size && lines.length > 1) lines = lines.slice(1); // the first line is cut in half
  return lines.slice(-maxLines).join('\n');
}

module.exports = { urlUp, readMetric, tailFile };
