'use strict';
// Rolling history for the charts, uptime and the incident list. Kept in one JSON file.
const { readJson, writeAtomic } = require('./store');

const HOUR = 3600000;
const LIVE_MAX = 32;        // samples for the "Now" charts
const HOURLY_MAX = 168;     // 7 days
const EVENTS_MAX = 500;
const EVENTS_TTL = 30 * 24 * HOUR;
const SERIES = ['metric', 'cpu', 'ram'];

class History {
  constructor(file, { now = Date.now } = {}) {
    this.file = file;
    this.now = now;
    this.live = {}; this.hourly = {}; this.up = {}; this.changed = {}; this.events = [];
    for (const s of SERIES) { this.live[s] = {}; this.hourly[s] = {}; }
    this.timer = null;
  }

  load() {
    const d = readJson(this.file, null);
    if (!d || typeof d !== 'object') return this;
    const obj = (x) => (x && typeof x === 'object' && !Array.isArray(x) ? x : {});
    for (const s of SERIES) { this.live[s] = obj(obj(d.live)[s]); this.hourly[s] = obj(obj(d.hourly)[s]); }
    this.up = obj(d.up); this.changed = obj(d.changed);
    this.events = Array.isArray(d.events) ? d.events : [];
    this.#pruneEvents();
    return this;
  }

  #hour() { return Math.floor(this.now() / HOUR) * HOUR; }

  add(series, id, value) {
    if (!Number.isFinite(value)) return;
    const live = (this.live[series][id] ||= []);
    live.push(value);
    if (live.length > LIVE_MAX) live.shift();
    const hourly = (this.hourly[series][id] ||= []);
    const h = this.#hour();
    if (hourly.length && hourly.at(-1).h === h) hourly.at(-1).v = value; else hourly.push({ h, v: value });
    while (hourly.length && hourly[0].h <= h - HOURLY_MAX * HOUR) hourly.shift();
    if (series === 'metric') {
      const c = this.changed[id];
      if (!c || c.v !== value) this.changed[id] = { v: value, at: this.now() };
    }
  }

  recent(series, id) { return (this.live[series][id] || []).slice(); }
  changedAt(id) { return this.changed[id] ? this.changed[id].at : null; }
  series(id) {
    const out = {};
    for (const s of SERIES) out[s] = (this.hourly[s][id] || []).slice();
    return out;
  }

  recordUp(id, isUp) {
    const h = this.#hour();
    const arr = (this.up[id] ||= []);
    if (!arr.length || arr.at(-1).h !== h) arr.push({ h, up: 0, total: 0 });
    arr.at(-1).total++;
    if (isUp) arr.at(-1).up++;
    while (arr.length && arr[0].h <= h - HOURLY_MAX * HOUR) arr.shift();
  }

  // Share of successful checks, in percent. Counted by clock time, so hours when the
  // app was closed are simply missing instead of stretching the window.
  availability(id, hours) {
    const from = this.#hour() - hours * HOUR;
    let up = 0, total = 0;
    for (const b of this.up[id] || []) if (b.h > from) { up += b.up; total += b.total; }
    if (!total) return null;
    const pct = Math.round((up / total) * 1000) / 10;
    return pct === 100 && up < total ? 99.9 : pct; // never round a real outage up to 100%
  }

  addEvent(a, kind, state) {
    const e = { id: a.id, name: a.name, emoji: a.emoji || '•', kind, state, at: this.now() };
    this.events.push(e);
    this.#pruneEvents();
    return e;
  }
  allEvents() { return this.events.slice().reverse(); }

  forget(id) {
    for (const s of SERIES) { delete this.live[s][id]; delete this.hourly[s][id]; }
    delete this.up[id]; delete this.changed[id];
    this.events = this.events.filter((e) => e.id !== id);
  }
  rename(from, to) {
    for (const m of [...SERIES.flatMap((s) => [this.live[s], this.hourly[s]]), this.up, this.changed]) {
      if (from in m) { m[to] = m[from]; delete m[from]; }
    }
    for (const e of this.events) if (e.id === from) e.id = to;
  }

  #pruneEvents() {
    const cutoff = this.now() - EVENTS_TTL;
    this.events = this.events.filter((e) => e && e.at >= cutoff).slice(-EVENTS_MAX);
  }

  saveSoon() {
    if (!this.file || this.timer) return;
    this.timer = setTimeout(() => this.flush(), 5000);
    if (this.timer.unref) this.timer.unref();
  }
  flush() {
    clearTimeout(this.timer);
    this.timer = null;
    if (!this.file) return;
    try {
      writeAtomic(this.file, JSON.stringify({
        live: this.live, hourly: this.hourly, up: this.up, changed: this.changed, events: this.events
      }));
    } catch (e) { console.error('history not saved:', e.message); }
  }
}

module.exports = { History, HOUR };
