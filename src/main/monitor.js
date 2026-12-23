'use strict';
// The heart of the app: polls the provider, keeps history, spots changes, restarts
// services that asked for it and decides when an alert is worth sending.
const { EventEmitter } = require('events');
const { UP, DOWN, metricNumber, transitionKind } = require('./status');
const { inQuietHours, buildDigest, escHtml, fmtDuration } = require('./telegram');

const HEAL_MAX = 3;                 // attempts per hour
const HEAL_GAP = 60000;             // pause between attempts
const HOUR = 3600000;

class Monitor extends EventEmitter {
  constructor({ provider, loadAgents, history, settings, sendTelegram, now = Date.now }) {
    super();
    Object.assign(this, { provider, loadAgents, history, settings, sendTelegram, now });
    this.statuses = {};
    this.system = null;
    this.loads = (provider.loadHistory || []).slice(); // recent system load, for the charts
    this.lastStates = new Map();
    this.downSince = new Map();
    this.observed = new Set();      // went down while we were watching, so healing is fair game
    this.tgAlerted = new Set();
    this.stallAlerted = new Set();
    this.healLog = new Map();       // id -> [timestamps]
    this.stoppedByUser = new Set(); // never fight the user: no healing and no alerts
    this.current = null;            // the poll in flight
    this.sampling = false;
  }

  // Overlapping calls share one poll.
  poll() {
    this.current ||= this.#poll().finally(() => { this.current = null; });
    return this.current;
  }

  // A fresh poll that starts after any poll already in flight (used after an action).
  async refresh() {
    if (this.current) await this.current.catch(() => {});
    return this.poll();
  }

  async #poll() {
    this.#sampleHost();
    const agents = this.loadAgents();
    const map = await this.provider.statuses(agents);
    for (const a of agents) this.#enrich(a, map[a.id]);
    for (const a of agents) this.#addCause(a, map, agents);
    for (const a of agents) this.#react(a, map[a.id]);
    this.lastStates = new Map(agents.map((a) => [a.id, map[a.id].state]));
    this.#forgetMissing(new Set(agents.map((a) => a.id)));
    this.statuses = map;
    this.history.saveSoon();
    this.#digest(agents);
    this.emit('statuses', map, agents);
    return map;
  }

  async #sampleHost() {
    if (this.sampling) return;
    this.sampling = true;
    try {
      const load = await this.provider.hostLoad();
      if (!load) return;
      this.loads.push(load);
      if (this.loads.length > 32) this.loads.shift();
      const series = (key) => this.loads.map((l) => l[key]).filter(Number.isFinite);
      this.system = { ...load, cpuHist: series('cpu'), ramHist: series('ramUsed').map((v) => Math.round(v * 10) / 10) };
      this.emit('system', this.system);
    } catch { /* the next poll tries again */ } finally { this.sampling = false; }
  }

  #enrich(a, st) {
    const h = this.history;
    if (st.metric) {
      const n = metricNumber(st.metric);
      if (n != null) {
        if (!st.stale) h.add('metric', a.id, n);
        st.metricChangedAt = h.changedAt(a.id);
        this.#checkStall(a, st);
      }
      st.history = h.recent('metric', a.id);
    }
    if (Number.isFinite(st.cpu)) { h.add('cpu', a.id, st.cpu); st.cpuHistory = h.recent('cpu', a.id); }
    if (Number.isFinite(st.rssMb)) { h.add('ram', a.id, st.rssMb); st.ramHistory = h.recent('ram', a.id); }
    if ((a.type === 'service' || a.type === 'web') && (UP.has(st.state) || DOWN.has(st.state))) {
      if (!this.stoppedByUser.has(a.id)) h.recordUp(a.id, UP.has(st.state));
      st.avail24 = h.availability(a.id, 24);
      st.avail7d = h.availability(a.id, 168);
    }
  }

  // "Runs, but the number stopped moving": a process can be alive and still do nothing.
  #checkStall(a, st) {
    const idle = st.metricChangedAt ? this.now() - st.metricChangedAt : 0;
    if (!a.metricStallHours || !UP.has(st.state) || idle <= a.metricStallHours * HOUR) { this.stallAlerted.delete(a.id); return; }
    st.stalledFor = idle;
    if (this.stallAlerted.has(a.id)) return;
    this.stallAlerted.add(a.id);
    this.#event(a, 'stall', st.state);
    this.#telegram(`⏱ <b>${escHtml(a.name)}</b> is running, but its metric has not changed for ${fmtDuration(idle)}`);
  }

  #addCause(a, map, agents) {
    if (!DOWN.has(map[a.id].state) || !Array.isArray(a.dependsOn)) return;
    const culprit = a.dependsOn.map((id) => agents.find((x) => x.id === id)).find((d) => d && DOWN.has(map[d.id].state));
    if (culprit) map[a.id].causeHint = culprit.name;
  }

  #react(a, st) {
    const prev = this.lastStates.get(a.id);
    const kind = prev ? transitionKind(prev, st.state) : null;
    const manual = this.stoppedByUser.has(a.id);

    if (kind === 'down') {
      this.#event(a, manual ? 'manual' : 'down', st.state);
      if (!manual) { this.observed.add(a.id); this.emit('alert', a, 'down', st); }
    }
    if (kind === 'up') {
      const since = this.downSince.get(a.id);
      this.#event(a, 'up', st.state);
      if (!manual) this.emit('alert', a, 'up', st);
      if (this.tgAlerted.has(a.id)) {
        this.#telegram(`✅ <b>${escHtml(a.name)}</b> is back${since ? ` after ${fmtDuration(this.now() - since)}` : ''}`);
      }
    }
    if (UP.has(st.state)) {
      for (const s of [this.downSince, this.tgAlerted, this.observed, this.stoppedByUser]) s.delete(a.id);
      return;
    }
    if (!DOWN.has(st.state) || manual) return;

    if (!this.downSince.has(a.id)) this.downSince.set(a.id, this.now());
    st.downSince = this.downSince.get(a.id);
    const downFor = this.now() - st.downSince;
    if (!this.tgAlerted.has(a.id) && downFor >= this.settings.get('tgDelayMin') * 60000) {
      this.tgAlerted.add(a.id);
      this.#telegram(`⚠️ <b>${escHtml(a.name)}</b> is down${downFor >= 60000 ? ` for ${fmtDuration(downFor)}` : ''}${a.port ? ` (port ${a.port})` : ''}`);
    }
    if (a.autoheal && a.launchLabel && this.observed.has(a.id)) this.#heal(a, st.state);
  }

  #heal(a, state) {
    const now = this.now();
    const log = (this.healLog.get(a.id) || []).filter((t) => now - t < HOUR);
    if (log.length >= HEAL_MAX || (log.length && now - log.at(-1) < HEAL_GAP)) return;
    log.push(now);
    this.healLog.set(a.id, log);
    this.#event(a, 'heal', state);
    this.#telegram(`🔧 <b>${escHtml(a.name)}</b>: automatic restart, attempt ${log.length} of ${HEAL_MAX}`);
    Promise.resolve(this.provider.control(a, 'restart')).catch((e) => console.error('auto restart failed:', e.message));
  }

  // A manual start, stop or restart from the window.
  async control(a, action) {
    const had = this.stoppedByUser.has(a.id);
    if (action === 'stop') this.stoppedByUser.add(a.id); else this.stoppedByUser.delete(a.id);
    const res = await this.provider.control(a, action);
    if (!res.ok) { if (had) this.stoppedByUser.add(a.id); else this.stoppedByUser.delete(a.id); }
    return res;
  }

  #event(a, kind, state) {
    this.history.addEvent(a, kind, state);
    this.emit('events', this.history.allEvents());
  }

  #telegram(text) {
    const s = this.settings;
    if (!s.get('tgEnabled')) return;
    if (inQuietHours(new Date(this.now()).getHours(), s.get('tgQuietFrom'), s.get('tgQuietTo'))) return;
    this.sendTelegram(text);
  }

  // Once a day at the chosen hour. Ignores quiet hours on purpose.
  #digest(agents) {
    const s = this.settings;
    if (!s.get('tgEnabled') || !s.get('tgDigest')) return;
    const d = new Date(this.now());
    const today = `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    if (d.getHours() !== s.get('tgDigestHour') || s.get('lastDigestDay') === today) return;
    s.set('lastDigestDay', today);
    this.sendTelegram(buildDigest({ agents, statuses: this.statuses, history: this.history, now: this.now() }));
  }

  rename(from, to) {
    this.history.rename(from, to);
    for (const m of [this.lastStates, this.downSince, this.healLog]) if (m.has(from)) { m.set(to, m.get(from)); m.delete(from); }
    for (const s of [this.observed, this.tgAlerted, this.stallAlerted, this.stoppedByUser]) if (s.delete(from)) s.add(to);
  }

  #forgetMissing(ids) {
    for (const c of [this.downSince, this.healLog, this.observed, this.tgAlerted, this.stallAlerted, this.stoppedByUser]) {
      for (const id of [...c.keys()]) if (!ids.has(id)) c.delete(id);
    }
  }
}

module.exports = { Monitor, HEAL_MAX, HEAL_GAP };
