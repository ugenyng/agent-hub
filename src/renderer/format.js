'use strict';
// Pure helpers: data in, text or markup out. Shared by the window and the unit tests.
(function (root) {
  const DOWN = ['stopped', 'down', 'degraded'];
  const ACTIVE = ['running', 'live'];
  const STATE_LABEL = {
    running: 'Running', live: 'Online', ready: 'Ready', degraded: 'Degraded', stopped: 'Stopped',
    down: 'Down', missing: 'Folder missing', sleeping: 'Sleeping', idle: 'No data', loading: 'Checking'
  };
  const TYPE_LABEL = { service: 'service', web: 'website', script: 'script', app: 'app', extension: 'extension' };
  const KIND = {
    down: { label: 'went down', icon: 'trend-down' },
    up: { label: 'recovered', icon: 'trend-up' },
    heal: { label: 'auto restart', icon: 'wrench' },
    stall: { label: 'metric stalled', icon: 'clock' },
    manual: { label: 'stopped by you', icon: 'stop' }
  };

  const esc = (s) => String(s == null ? '' : s).replace(/[&<>"']/g, (c) =>
    ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const slug = (s) => String(s || '').toLowerCase().normalize('NFKD')
    .replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40);

  // Logins are never shown in full: "admin / ••••••"
  function maskAuth(s) {
    const i = String(s).indexOf('/');
    return i > 0 ? `${String(s).slice(0, i).trim()} / ••••••` : '••••••';
  }

  function duration(ms) {
    const m = Math.max(1, Math.round(ms / 60000));
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60);
    if (h < 48) return `${h}h ${m % 60}m`;
    return `${Math.floor(h / 24)}d ${h % 24}h`;
  }

  function ago(ts, now = Date.now()) {
    const s = Math.max(0, Math.round((now - ts) / 1000));
    if (s < 45) return 'just now';
    const m = Math.round(s / 60);
    if (m < 60) return `${m} min ago`;
    const h = Math.round(m / 60);
    if (h < 24) return `${h}h ago`;
    return `${Math.round(h / 24)}d ago`;
  }

  const when = (ts) => new Date(ts).toLocaleString('en-US', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hour12: false });
  const ram = (mb) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);
  const count = (n, one, many) => `${n} ${n === 1 ? one : many}`;
  const notAnswering = (n) => (n === 1 ? '1 service is not answering' : `${n} services are not answering`);

  function greeting(hour) {
    if (hour < 5) return 'Good night';
    if (hour < 12) return 'Good morning';
    if (hour < 18) return 'Good afternoon';
    return 'Good evening';
  }

  function deltaChip(hist) {
    if (!Array.isArray(hist) || hist.length < 2) return '';
    const d = hist[hist.length - 1] - hist[0];
    if (!d) return '<span class="delta flat">no change</span>';
    const abs = Math.abs(d);
    const val = (abs < 10 ? Math.round(abs * 10) / 10 : Math.round(abs)).toLocaleString('en-US');
    return `<span class="delta ${d > 0 ? 'up' : 'down'}">${d > 0 ? '▲ +' : '▼ −'}${val}</span>`;
  }

  // Line with a soft fill. `points` is a list of numbers or of { h: time, v: value }.
  let chartId = 0;
  function areaChart(points, { color = '#2dd4bf', height = 104, unit = '' } = {}) {
    if (!Array.isArray(points) || points.length < 2) return '<div class="chart-empty">Collecting history…</div>';
    const timed = typeof points[0] === 'object';
    const vals = timed ? points.map((p) => p.v) : points;
    const w = 560, pad = 6, n = vals.length;
    const min = Math.min(...vals), max = Math.max(...vals);
    const t0 = timed ? points[0].h : 0, t1 = timed ? points[n - 1].h : n - 1;
    const x = (i) => pad + (((timed ? points[i].h : i) - t0) / ((t1 - t0) || 1)) * (w - 2 * pad);
    // a flat line sits in the middle instead of on the floor
    const y = (v) => (max === min ? height / 2 : height - pad - ((v - min) / (max - min)) * (height - 2 * pad));
    const line = vals.map((v, i) => `${x(i).toFixed(1)},${y(v).toFixed(1)}`).join(' ');
    const id = `chart-fill-${++chartId}`;
    const data = vals.map((v, i) => [Math.round((x(i) / w) * 1000) / 1000, v, ...(timed ? [points[i].h] : [])]);
    return `<div class="chart-wrap" data-points="${esc(JSON.stringify(data))}" data-unit="${esc(unit)}" style="height:${height}px">
      <svg class="bigchart" viewBox="0 0 ${w} ${height}" preserveAspectRatio="none" width="100%" height="${height}" aria-hidden="true">
        <defs><linearGradient id="${id}" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stop-color="${color}" stop-opacity=".28"/><stop offset="1" stop-color="${color}" stop-opacity=".02"/></linearGradient></defs>
        <polygon points="${pad},${height - pad} ${line} ${w - pad},${height - pad}" fill="url(#${id})"/>
        <polyline points="${line}" fill="none" stroke="${color}" stroke-width="2" vector-effect="non-scaling-stroke" stroke-linejoin="round" stroke-linecap="round"/>
      </svg><span class="chart-dot" style="left:${((x(n - 1) / w) * 100).toFixed(2)}%;top:${((y(vals[n - 1]) / height) * 100).toFixed(2)}%;background:${color}"></span></div>`;
  }

  function lastHours(points, hours, now = Date.now()) {
    return (points || []).filter((p) => p.h > now - hours * 3600000);
  }

  // One dot per incident on a 7 day axis.
  function timeline(events, { days = 7, now = Date.now() } = {}) {
    const start = now - days * 86400000;
    const recent = (events || []).filter((e) => e.at >= start);
    if (!recent.length) return '<div class="chart-empty">No incidents this week</div>';
    const dots = recent.map((e) => {
      const left = Math.min(99, Math.max(1, ((e.at - start) / (now - start)) * 100)).toFixed(1);
      const kind = KIND[e.kind] ? e.kind : 'manual';
      return `<span class="tl-dot ${kind}" style="left:${left}%" title="${esc(KIND[kind].label)}, ${esc(when(e.at))}"></span>`;
    }).join('');
    return `<div class="tl-line">${dots}</div>`;
  }

  // "Running · port 4100 is listening · up 3d 4h"
  function statusLine(st) {
    const state = st.state || 'loading';
    const parts = [STATE_LABEL[state] || state, ...(st.detail || [])];
    if (st.uptime) parts.push(`up ${st.uptime}`);
    if (st.causeHint) parts.push(`probably because of ${st.causeHint}`);
    if (st.stalledFor) parts.push(`metric unchanged for ${duration(st.stalledFor)}`);
    return parts.join(' · ');
  }

  // Markdown report. Leaves out logins, commands and local paths, so it can be shared.
  function report({ registry, statuses, system, now = new Date() }) {
    const all = (registry.groups || []).flatMap((g) => g.agents || []);
    const st = (a) => statuses[a.id] || {};
    const active = all.filter((a) => ACTIVE.includes(st(a).state)).length;
    const down = all.filter((a) => DOWN.includes(st(a).state)).length;
    const out = ['# Agent Hub report', '', when(now.getTime()), '', `Running: ${active} · Not answering: ${down} · Total: ${all.length}`];
    if (system && system.cpu != null) {
      out.push(`System: CPU ${system.cpu}%${system.ramTotal ? `, RAM ${system.ramUsed.toFixed(1)} of ${system.ramTotal.toFixed(0)} GB` : ''}`);
    }
    for (const g of registry.groups || []) {
      if (!(g.agents || []).length) continue;
      out.push('', `## ${g.title}`, '');
      for (const a of g.agents) {
        const s = st(a);
        const bits = [STATE_LABEL[s.state] || 'No data'];
        if (a.port) bits.push(`port ${a.port}`);
        if (s.metric) bits.push(s.metric);
        if (Number.isFinite(s.cpu)) bits.push(`CPU ${s.cpu.toFixed(0)}%`);
        if (Number.isFinite(s.rssMb)) bits.push(ram(s.rssMb));
        if (s.avail7d != null) bits.push(`uptime 7d ${s.avail7d}%`);
        out.push(`- **${a.name}**: ${bits.join(' · ')}`);
      }
    }
    return out.join('\n') + '\n';
  }

  Object.assign(root, {
    DOWN, ACTIVE, STATE_LABEL, TYPE_LABEL, KIND, esc, slug, maskAuth, duration, ago, when, ram, count,
    notAnswering, greeting, deltaChip, areaChart, lastHours, timeline, statusLine, report
  });
})(typeof module !== 'undefined' && module.exports ? module.exports : (window.Fmt = {}));
