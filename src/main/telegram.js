'use strict';
const https = require('https');
const { DOWN, fmtDuration } = require('./status');

const escHtml = (s) => String(s == null ? '' : s).replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' }[c]));

function send(token, chatId, text) {
  if (!token || !chatId) return Promise.resolve({ ok: false, msg: 'add a bot token and a chat ID first' });
  return new Promise((resolve) => {
    const body = JSON.stringify({ chat_id: chatId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
    const req = https.request({
      hostname: 'api.telegram.org', path: `/bot${token}/sendMessage`, method: 'POST', timeout: 9000,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(body) }
    }, (res) => {
      let data = '';
      res.on('data', (c) => { data += c; });
      res.on('end', () => {
        if (res.statusCode === 200) return resolve({ ok: true });
        let why = `HTTP ${res.statusCode}`;
        try { why = JSON.parse(data).description || why; } catch { /* keep the code */ }
        resolve({ ok: false, msg: why });
      });
    });
    req.on('error', () => resolve({ ok: false, msg: 'no connection to Telegram' }));
    req.on('timeout', () => req.destroy());
    req.end(body);
  });
}

// Works across midnight (23 to 9). Equal hours mean "off".
function inQuietHours(hour, from, to) {
  if (from === to) return false;
  return from < to ? hour >= from && hour < to : hour >= from || hour < to;
}

function buildDigest({ agents, statuses, history, now = Date.now() }) {
  const recent = history.events.filter((e) => e.at >= now - 86400000);
  const count = (kind) => recent.filter((e) => e.kind === kind).length;
  const downNow = agents.filter((a) => statuses[a.id] && DOWN.has(statuses[a.id].state));
  const lines = ['🌅 <b>Agent Hub: last 24 hours</b>'];
  lines.push(count('down') ? `Incidents: ${count('down')}${count('heal') ? ` · auto restarts: ${count('heal')}` : ''}` : 'No incidents ✨');
  lines.push(downNow.length ? `Down now: ${downNow.map((a) => escHtml(`${a.emoji || ''} ${a.name}`.trim())).join(', ')}` : 'Everything is running ✅');
  const worst = agents.map((a) => ({ a, up: history.availability(a.id, 24) }))
    .filter((x) => x.up != null && x.up < 100).sort((x, y) => x.up - y.up).slice(0, 3);
  if (worst.length) lines.push('Uptime 24h: ' + worst.map((x) => `${escHtml(x.a.name)} ${x.up}%`).join(' · '));
  return lines.join('\n');
}

module.exports = { send, inQuietHours, buildDigest, escHtml, fmtDuration };
