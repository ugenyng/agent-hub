'use strict';
const { readJson, writeAtomic } = require('./store');

const DEFAULTS = Object.freeze({
  notify: true, sound: true, pollSec: 20, theme: 'dark', shortcuts: true, introSeen: false, bounds: null,
  tgEnabled: false, tgToken: '', tgChatId: '',
  tgDelayMin: 3,                    // alert only when something is down for this long
  tgQuietFrom: 23, tgQuietTo: 9,    // quiet hours; the digest still arrives
  tgDigest: true, tgDigestHour: 9, lastDigestDay: ''
});

const bool = (v) => !!v;
const int = (min, max) => (v, old) => {
  const n = parseInt(v, 10);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, n)) : old;
};
// What the window may change, and how each value is checked.
const EDITABLE = {
  notify: bool, sound: bool, shortcuts: bool, introSeen: bool, tgEnabled: bool, tgDigest: bool,
  pollSec: int(5, 300), tgDelayMin: int(0, 120), tgQuietFrom: int(0, 23), tgQuietTo: int(0, 23), tgDigestHour: int(0, 23),
  theme: (v) => (v === 'light' ? 'light' : 'dark'),
  tgToken: (v, old) => { const s = String(v || '').trim(); return !s || /^\d+:[\w-]+$/.test(s) ? s : old; },
  tgChatId: (v, old) => { const s = String(v || '').trim(); return !s || /^(-?\d+|@\w+)$/.test(s) ? s : old; }
};

class Settings {
  constructor(file) {
    this.file = file;
    this.data = { ...DEFAULTS };
    const saved = readJson(file, null);
    if (saved && typeof saved === 'object') {
      for (const k of Object.keys(DEFAULTS)) {
        if (k in saved) this.data[k] = EDITABLE[k] ? EDITABLE[k](saved[k], DEFAULTS[k]) : saved[k];
      }
    }
  }
  get(key) { return this.data[key]; }
  // Internal write, for values the window does not control.
  set(key, value) { this.data[key] = value; this.save(); }
  patch(p) {
    const rejected = [];
    for (const [k, v] of Object.entries(p && typeof p === 'object' ? p : {})) {
      if (!Object.hasOwn(EDITABLE, k)) continue;
      const next = EDITABLE[k](v, this.data[k]);
      if ((k === 'tgToken' || k === 'tgChatId') && String(v || '').trim() !== next) rejected.push(k);
      this.data[k] = next;
    }
    this.save();
    return rejected;
  }
  // Sent to the window. The bot token itself never leaves the main process.
  public() {
    const { tgToken, bounds, lastDigestDay, ...rest } = this.data;
    return { ...rest, tgTokenSet: !!tgToken };
  }
  save() {
    if (!this.file) return;
    try { writeAtomic(this.file, JSON.stringify(this.data, null, 2) + '\n'); }
    catch (e) { console.error('settings not saved:', e.message); }
  }
}

module.exports = { Settings, DEFAULTS };
