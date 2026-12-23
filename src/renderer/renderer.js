'use strict';

const F = window.Fmt;
const { esc } = F;
const api = window.hub;
const $ = (sel) => document.querySelector(sel);
const ic = (name) => `<svg class="ic" aria-hidden="true"><use href="#i-${name}"/></svg>`;
const mainEl = $('#main');

// ---------- state ----------
let registry = { groups: [] };
let statuses = {};
let eventsList = [];          // newest first
let systemInfo = null;
let demo = false;
let version = '';
let settings = { notify: true, introSeen: true };
let lastUpdate = 0;
let lastSeenEventAt = 0;
let discovered = [];

let view = 'overview';        // 'overview' | 'agent'
let selectedId = null;
let filter = '';
let problemsOnly = false;
let kbIndex = -1;             // keyboard cursor in the sidebar
let compact = false;

let pendingAction = null;     // { id, act } waiting for a second click
let openLogsId = null;
let logsText = '';
let detailRange = 'now';      // 'now' | '24h' | '7d'
let detailSeries = null;

const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* private mode */ } }
};

const statusOf = (a) => statuses[a.id] || {};
const stateOf = (a) => statusOf(a).state || 'loading';
const isDown = (a) => F.DOWN.includes(stateOf(a));
const isActive = (a) => F.ACTIVE.includes(stateOf(a));
const controllable = (a) => a.type === 'service' && !!a.launchLabel;
const allAgents = () => (registry.groups || []).flatMap((g) => (g.agents || []).map((a) => ({ ...a, group: g.title })));
const agentById = (id) => allAgents().find((a) => a.id === id) || null;

function matchesFilter(a) {
  if (problemsOnly && !isDown(a)) return false;
  return !filter || [a.name, a.subtitle, a.id, a.type, a.group].join(' ').toLowerCase().includes(filter);
}
const visibleAgents = () => allAgents().filter(matchesFilter);

const GROUP_COLORS = ['#818cf8', '#2dd4bf', '#38bdf8', '#f472b6', '#fbbf24', '#a78bfa', '#4ade80', '#fb7185'];
function groupColor(title) {
  const i = (registry.groups || []).findIndex((g) => g.title === title);
  return GROUP_COLORS[Math.max(0, i) % GROUP_COLORS.length];
}
const loadColor = (cpu) => (cpu >= 60 ? '#f28b82' : cpu >= 25 ? '#fbbf24' : '#4ade80');

// ---------- small pieces of markup ----------
const dot = (state) => `<span class="ni-dot ${esc(state)}"></span>`;
const badge = (state) => `<span class="badge ${esc(state)}"><span class="dot"></span>${esc(F.STATE_LABEL[state] || state)}</span>`;
const emojiOf = (a) => esc(a.emoji || '•');
const staleTag = (st) => (st.stale ? ' <span class="stale" title="The source did not answer, this is the last known value">⏱</span>' : '');

function eventRow(e, time) {
  const kind = F.KIND[e.kind] ? e.kind : 'manual';
  return `<div class="ev-row ${kind}" data-agent="${esc(e.id)}" role="button" tabindex="0" title="Open ${esc(e.name)}">
    <span class="ev-ic">${ic(F.KIND[kind].icon)}</span>
    <span class="ev-nm">${esc(e.emoji || '•')} ${esc(e.name)}</span>
    <span class="ev-st">${F.KIND[kind].label}</span>
    <span class="ev-ago">${esc(time)}</span></div>`;
}

// ---------- sidebar ----------
let sidebarCollapsed = store.get('sidebar') === '1';
function applySidebar() { document.documentElement.dataset.sidebar = sidebarCollapsed ? 'collapsed' : ''; }
function toggleSidebar() {
  sidebarCollapsed = !sidebarCollapsed;
  store.set('sidebar', sidebarCollapsed ? '1' : '0');
  applySidebar();
  renderSidebar();
}

function renderSidebar() {
  const unread = eventsList.filter((e) => e.at > lastSeenEventAt).length;
  let h = `<div class="nav-item nav-ov ${view === 'overview' ? 'active' : ''}" data-nav="overview" role="button" tabindex="0" title="Overview">
    <span class="ni-ic">${ic('grid')}</span><span class="ni-label">Overview</span>${unread ? `<span class="ni-badge">${unread}</span>` : ''}</div>`;
  const shown = visibleAgents();
  let lastGroup = null;
  shown.forEach((a, i) => {
    if (a.group !== lastGroup) {
      lastGroup = a.group;
      h += `<div class="nav-group" style="--gc:${groupColor(a.group)}"><span class="ng-swatch"></span>${esc(a.group)}</div>`;
    }
    const cls = `${view === 'agent' && selectedId === a.id ? 'active' : ''} ${i === kbIndex ? 'kbfocus' : ''}`;
    h += `<div class="nav-item ${cls}" data-agent="${esc(a.id)}" role="button" tabindex="0" title="${esc(a.name)}: ${esc(F.STATE_LABEL[stateOf(a)] || '')}">
      ${dot(stateOf(a))}<span class="ni-emoji">${emojiOf(a)}</span><span class="ni-label">${esc(a.name)}</span></div>`;
  });
  if ((filter || problemsOnly) && !shown.length) h += '<div class="nav-empty">Nothing found</div>';
  $('#nav').innerHTML = h;

  const flat = allAgents();
  const down = flat.filter(isDown).length;
  $('#side-foot').innerHTML = `<span class="sf-dot ${down ? 'bad' : 'ok'}"></span>
    <span class="sf-txt">${flat.filter(isActive).length} running · ${flat.length} total<br><span id="sf-upd">${updatedText()}</span></span>
    ${down || problemsOnly ? `<button class="sf-filter ${problemsOnly ? 'on' : ''}" id="sf-filter" title="Show only problems">${ic('alert')} ${down}</button>` : ''}
    <button class="sf-collapse" id="sf-collapse" title="${sidebarCollapsed ? 'Expand' : 'Collapse'} sidebar">${ic(sidebarCollapsed ? 'chev-right' : 'chev-left')}</button>`;
}

function updatedText() {
  if (!lastUpdate) return '';
  const s = Math.round((Date.now() - lastUpdate) / 1000);
  return s < 3 ? 'checked just now' : s < 60 ? `checked ${s}s ago` : `checked ${Math.round(s / 60)}m ago`;
}
setInterval(() => { const el = $('#sf-upd'); if (el && !document.hidden) el.textContent = updatedText(); }, 1000);

// ---------- overview ----------
function registryNotice() {
  if (registry.error) {
    return `<div class="notice bad">${ic('alert')}<div><b>The registry file cannot be read</b><p>${esc(registry.error)}. Nothing was changed. Fix the file or restore a copy from the registry-backups folder.</p></div>
      <button class="btn" data-open-registry>Show file</button></div>`;
  }
  if ((registry.warnings || []).length) {
    return `<div class="notice">${ic('alert')}<div><b>${F.count(registry.warnings.length, 'entry in the registry needs', 'entries in the registry need')} attention</b>
      <p>${registry.warnings.slice(0, 4).map(esc).join('<br>')}</p></div><button class="btn" data-open-registry>Show file</button></div>`;
  }
  return '';
}

function emptyState() {
  return `<div class="ov"><div class="empty-state">
    <img class="es-logo" src="../../assets/logo.svg" alt="">
    <div class="es-title">No agents yet</div>
    <div class="es-text">Add a service, a script or a website, and Agent Hub starts watching it.</div>
    <div class="es-actions">
      <button class="btn primary" data-add-agent>${ic('plus')} Add an agent</button>
      <button class="btn" data-scan>${ic('search')} Find my launchd services</button>
      <button class="btn" data-demo="on">${ic('sparkles')} Try the demo</button>
    </div>
    <div class="es-hint">The demo uses invented agents and does not touch your Mac.</div>
  </div></div>`;
}

function resourceStrip(flat) {
  const sys = systemInfo;
  const agentsCpu = Math.round(flat.reduce((n, a) => n + (statusOf(a).cpu || 0), 0));
  const agentsRam = flat.reduce((n, a) => n + (statusOf(a).rssMb || 0), 0);
  const cpu = sys && sys.cpu != null ? sys.cpu : null;
  const ramOk = sys && sys.ramTotal;
  const chart = (list, opts) => ((list || []).length > 1 ? `<div class="res-chart">${F.areaChart(list, { height: 30, ...opts })}</div>` : '');
  return `<div class="res-strip">
    <div class="res"><div class="res-top"><span class="res-lbl">System CPU</span><span class="res-val">${cpu == null ? '…' : `${cpu}%`}</span></div>
      <div class="res-bar"><div class="res-fill cpu" style="width:${Math.min(100, cpu || 0)}%"></div></div>${chart(sys && sys.cpuHist, { unit: '%' })}
      <div class="res-note">agents: ${agentsCpu}% of one core</div></div>
    <div class="res"><div class="res-top"><span class="res-lbl">System RAM</span><span class="res-val">${ramOk ? `${sys.ramUsed.toFixed(1)} / ${sys.ramTotal.toFixed(0)} GB` : '…'}</span></div>
      <div class="res-bar"><div class="res-fill ram" style="width:${ramOk ? Math.round((sys.ramUsed / sys.ramTotal) * 100) : 0}%"></div></div>${chart(sys && sys.ramHist, { color: '#818cf8', unit: ' GB' })}
      <div class="res-note">agents: ${F.ram(agentsRam)}</div></div>
  </div>`;
}

function metricCard(a) {
  const st = statusOf(a);
  const confirming = pendingAction && pendingAction.id === a.id;
  const id = esc(a.id);
  const quick = controllable(a) ? `<div class="mc-qa">
    ${isDown(a) ? `<button class="qa" data-act="start" data-id="${id}" title="Start">${ic('play')}</button>` : ''}
    <button class="qa" data-act="restart" data-id="${id}" data-danger="1" title="Restart">${ic('refresh')}</button>
    <button class="qa stop" data-act="stop" data-id="${id}" data-danger="1" title="Stop">${ic('stop')}</button></div>` : '';
  const confirm = confirming ? `<div class="mc-confirm"><span>${pendingAction.act === 'stop' ? 'Stop it?' : 'Restart it?'}</span>
    <button class="qa yes" data-act="${pendingAction.act}" data-id="${id}" data-danger="1">Yes</button>
    <button class="qa" data-act="cancel" data-id="${id}">No</button></div>` : '';
  return `<div class="mcard ${confirming ? 'confirming' : ''}" data-agent="${id}" role="button" tabindex="0" style="--gc:${groupColor(a.group)}" title="Open ${esc(a.name)}">
    <div class="mc-head"><span class="mc-emoji">${emojiOf(a)}</span><span class="mc-name">${esc(a.name)}</span>${quick}${dot(stateOf(a))}</div>
    ${confirm}
    <div class="mc-row"><span class="mc-metric">${esc(st.metric)}${staleTag(st)}</span></div>
    <div class="mc-chart">${F.areaChart(st.history, { color: groupColor(a.group), height: 40 })}</div></div>`;
}

function renderOverview() {
  const flat = allAgents();
  if (!flat.length) { mainEl.innerHTML = registry.error || (registry.warnings || []).length ? `<div class="ov">${registryNotice()}</div>` : emptyState(); return; }
  markEventsSeen();
  if (flat.every((a) => stateOf(a) === 'loading')) {
    mainEl.innerHTML = `<div class="ov"><div class="sk sk-hero"></div><div class="sk-row">${'<div class="sk sk-res"></div>'.repeat(2)}</div><div class="sk-grid">${'<div class="sk sk-card"></div>'.repeat(4)}</div></div>`;
    return;
  }
  const down = flat.filter(isDown);
  const active = flat.filter(isActive).length;
  const restartable = down.filter(controllable);
  const waiting = flat.filter((a) => statusOf(a).metricNeedsApproval);
  const links = (list) => list.map((a) => `<span class="hc-link" data-agent="${esc(a.id)}" role="button" tabindex="0">${esc(a.name)}</span>`).join(' · ');

  let h = registryNotice();
  h += `<div class="hero"><div class="hero-l"><div class="hero-greet">${F.greeting(new Date().getHours())}</div>
    <div class="hero-health ${down.length ? 'bad' : 'ok'}"><span class="hh-badge">${ic(down.length ? 'alert' : 'check')}</span>
      <div class="hh-tx"><div class="hh-t">${down.length ? F.notAnswering(down.length) : 'Everything is running'}</div>
      <div class="hh-s">${down.length ? links(down) : `${active} running · ${flat.length} total`}</div></div></div>
    ${restartable.length ? `<button class="btn stop heal-all" data-heal-all>${ic('refresh')} Restart all (${restartable.length})</button>` : ''}</div></div>`;
  if (waiting.length) {
    h += `<div class="notice info">${ic('key')}<div><b>${F.count(waiting.length, 'metric waits', 'metrics wait')} for your approval</b><p>These metrics run a command: ${links(waiting)}</p></div></div>`;
  }
  h += resourceStrip(flat);
  const withMetric = flat.filter((a) => statusOf(a).metric);
  if (withMetric.length) h += `<div class="ov-sec">Live metrics</div><div class="metric-grid">${withMetric.map(metricCard).join('')}</div>`;
  if (eventsList.length) {
    h += `<div class="ov-sec ov-sec-row"><span>Recent events</span><button class="sec-link" data-all-events>full history →</button></div>
      <div class="ev-list">${eventsList.slice(0, 4).map((e) => eventRow(e, F.ago(e.at))).join('')}</div>`;
  }
  mainEl.innerHTML = `<div class="ov">${h}</div>`;
}

// ---------- agent screen ----------
function agentActions(a) {
  const acts = [];
  if (a.url) acts.push({ act: 'open-url', icon: 'external', label: 'Open in browser', desc: a.url, primary: true });
  if (controllable(a)) {
    if (!isActive(a)) acts.push({ act: 'start', icon: 'play', label: a.schedule === 'periodic' ? 'Run now' : 'Start', desc: 'Start the service', go: true });
    acts.push({ act: 'restart', icon: 'refresh', label: 'Restart', desc: 'Stop the service and start it again', danger: true });
    acts.push({ act: 'stop', icon: 'stop', label: 'Stop', desc: 'Stop the service until you start it again', danger: true });
  }
  if (a.run) acts.push({ act: 'run', icon: 'zap', label: 'Run in Terminal', desc: a.run, go: true });
  if (a.log) acts.push({ act: 'logs', icon: 'file', label: openLogsId === a.id ? 'Hide log' : 'Show log', desc: 'The last lines of the log file' });
  if (a.folder) acts.push({ act: 'open-folder', icon: 'folder', label: 'Open folder', desc: 'Open in Finder' });
  return acts;
}

function actionsBlock(a) {
  const id = esc(a.id);
  const acts = agentActions(a);
  const button = (x) => `<button class="btn ${x.primary ? 'primary' : x.go ? 'go' : x.danger ? 'stop' : ''}" data-act="${x.act}" data-id="${id}" ${x.danger ? 'data-danger="1"' : ''} title="${esc(x.desc)}">${ic(x.icon)}<span>${esc(x.label)}</span></button>`;
  let h = '';
  if (pendingAction && pendingAction.id === a.id) {
    const verb = pendingAction.act === 'stop' ? 'Stop' : 'Restart';
    h += `<div class="confirm-bar"><span class="cb-q">${verb} ${esc(a.name)}?</span>
      <button class="btn stop" data-act="${pendingAction.act}" data-id="${id}" data-danger="1">Yes, ${verb.toLowerCase()}</button>
      <button class="btn" data-act="cancel" data-id="${id}">Cancel</button></div>`;
  }
  const primary = acts.filter((x) => x.primary), rest = acts.filter((x) => !x.primary);
  if (primary.length) h += `<div class="act-primary">${primary.map(button).join('')}</div>`;
  if (rest.length) h += `<div class="act-grid">${rest.map(button).join('')}</div>`;
  return `<div class="d-block"><div class="d-h">${ic('zap')} Actions</div>${h || '<div class="d-hint">Nothing to do here. Add a URL, a folder or a launchd label.</div>'}</div>`;
}

function chartsBlock(st) {
  const data = (kind, live) => {
    if (detailRange === 'now') return live;
    return F.lastHours(detailSeries && detailSeries[kind], detailRange === '24h' ? 24 : 168);
  };
  const card = (label, value, extra, chart) => `<div class="chart-card"><div class="cc-head"><span class="cc-lbl">${label}</span><span class="cc-val">${value}</span>${extra}</div>${chart}</div>`;
  const charts = [];
  if (st.metric) charts.push(card('Metric', esc(st.metric) + staleTag(st), detailRange === 'now' ? F.deltaChip(st.history) : '', F.areaChart(data('metric', st.history))));
  if (Number.isFinite(st.cpu)) charts.push(card('CPU load', `${st.cpu.toFixed(0)}%`, '', F.areaChart(data('cpu', st.cpuHistory), { color: loadColor(st.cpu), unit: '%' })));
  if (Number.isFinite(st.rssMb)) charts.push(card('Memory', F.ram(st.rssMb), '', F.areaChart(data('ram', st.ramHistory), { color: '#818cf8', unit: ' MB' })));
  if (!charts.length) return '';
  const seg = [['now', 'Now'], ['24h', '24h'], ['7d', '7d']].map(([v, l]) => `<button data-range="${v}" class="${detailRange === v ? 'on' : ''}">${l}</button>`).join('');
  return `<div class="d-block"><div class="d-h spread"><span>${ic('sliders')} Charts</span><div class="range-seg">${seg}</div></div><div class="charts">${charts.join('')}</div></div>`;
}

function incidentsBlock(a) {
  const list = eventsList.filter((e) => e.id === a.id);
  if (!list.length) return '';
  const n = (k) => list.filter((e) => e.kind === k).length;
  return `<div class="d-block"><div class="d-h spread"><span>${ic('clock')} Incidents</span>
    <span class="tl-legend"><span class="tl-l down">▼ ${n('down')}</span><span class="tl-l up">▲ ${n('up')}</span>${n('heal') ? `<span class="tl-l heal">${ic('wrench')} ${n('heal')}</span>` : ''}</span></div>
    <div class="timeline-card">${F.timeline(list)}<div class="tl-axis"><span>7 days ago</span><span>now</span></div></div>
    <div class="ev-list">${list.slice(0, 6).map((e) => eventRow(e, F.when(e.at))).join('')}</div></div>`;
}

function detailsBlock(a) {
  const st = statusOf(a);
  const copy = (raw, html) => `<span class="copyable" data-copy="${esc(raw)}" role="button" tabindex="0" title="Copy">${html}<span class="cp-ic">${ic('copy')}</span></span>`;
  const code = (v) => copy(v, `<code>${esc(v)}</code>`);
  const chip = (d) => `<span class="hc-link dep-chip" data-agent="${esc(d.id)}" role="button" tabindex="0">${emojiOf(d)} ${esc(d.name)}</span>`;
  const rows = [];
  if (a.url) rows.push(['external', 'URL', code(a.url)]);
  if (a.port) rows.push(['external', 'Port', code(String(a.port))]);
  if (a.launchLabel) rows.push(['settings', 'launchd label', code(a.launchLabel)]);
  if (a.schedule === 'periodic') rows.push(['clock', 'Schedule', `expected every ${esc(a.expectHours || 26)}h`]);
  if (a.auth) rows.push(['key', 'Login', `<span class="copyable" data-copy-auth="${esc(a.id)}" role="button" tabindex="0" title="Copy the full login">${esc(F.maskAuth(a.auth))}<span class="cp-ic">${ic('copy')}</span></span>`]);
  if (a.folder) rows.push(['folder', 'Folder', code(a.folder)]);
  if (a.log) rows.push(['file', 'Log', code(a.log)]);
  if (a.run) rows.push(['zap', 'Command', code(a.run)]);
  rows.push(['sliders', 'Type', esc(F.TYPE_LABEL[a.type] || a.type)]);
  if (a.autoheal) rows.push(['wrench', 'Auto restart', '<span class="ah-on">on</span>']);
  if ((a.dependsOn || []).length) rows.push(['arrow-right', 'Depends on', a.dependsOn.map((id) => { const d = agentById(id); return d ? chip(d) : esc(id); }).join(' ')]);
  const users = allAgents().filter((x) => (x.dependsOn || []).includes(a.id));
  if (users.length) rows.push(['arrow-right', 'Used by', users.map(chip).join(' ')]);
  if (st.metricChangedAt) {
    rows.push(['clock', 'Metric changed', F.ago(st.metricChangedAt) + (st.stalledFor ? ` <span class="stall-chip">stalled for ${F.duration(st.stalledFor)}</span>` : '')]);
  }
  return `<div class="d-block"><div class="d-h">${ic('help')} Details</div><div class="d-meta">${rows.map(([icon, k, v]) =>
    `<div class="dm-row"><span class="dm-ic">${ic(icon)}</span><span class="dm-k">${k}</span><span class="dm-v">${v}</span></div>`).join('')}</div></div>`;
}

function detailHTML(a) {
  const st = statusOf(a);
  const state = stateOf(a);
  const tone = ['running', 'live', 'sleeping'].includes(state) ? 'ok' : isDown(a) ? 'bad' : 'neu';
  let h = `<div class="d-hero ${tone}"><div class="d-emoji">${emojiOf(a)}</div>
    <div class="d-htx"><div class="d-title"><span class="d-name">${esc(a.name)}</span> ${badge(state)}</div>
      ${a.subtitle ? `<div class="d-sub">${esc(a.subtitle)}</div>` : ''}
      <div class="d-status">${esc(F.statusLine(st))}</div></div>
    <button class="d-edit" data-edit="${esc(a.id)}" title="Edit agent">${ic('pencil')}</button></div>`;

  if (st.avail24 != null || st.avail7d != null) {
    const tile = (v, label) => {
      const cls = v == null ? '' : v >= 99 ? 'g' : v >= 95 ? 'a' : 'r';
      return `<div class="av"><div class="av-top"><div class="av-num ${cls}">${v == null ? '…' : `${v}%`}</div><div class="av-lbl">${label}</div></div>
        <div class="av-bar"><div class="av-fill ${cls}" style="width:${v || 0}%"></div></div></div>`;
    };
    h += `<div class="d-avail">${tile(st.avail24, 'uptime, 24 hours')}${tile(st.avail7d, 'uptime, 7 days')}</div>`;
  }
  if (st.metricNeedsApproval) {
    h += `<div class="notice info">${ic('key')}<div><b>This metric runs a command</b><p><code>${esc(a.metric.cmd)}</code></p><p>Agent Hub runs it only after you allow it.</p></div>
      <button class="btn primary" data-act="approve-metric" data-id="${esc(a.id)}">Review…</button></div>`;
  }
  if (st.metricFailed) h += `<div class="notice">${ic('alert')}<div><b>The metric has no value</b><p>The ${a.metric.type === 'sqlite' ? 'database query' : 'command'} failed or printed nothing.</p></div></div>`;
  if (a.notes) h += `<div class="d-block"><div class="d-h">${ic('help')} What it does</div><div class="d-notes">${esc(a.notes)}</div></div>`;
  h += actionsBlock(a);
  if (openLogsId === a.id) {
    h += `<div class="d-block"><div class="d-h">${ic('file')} Log <button class="mini-btn" data-act="logs-refresh" data-id="${esc(a.id)}">${ic('refresh')} refresh</button></div><pre class="d-logs">${esc(logsText || '(empty)')}</pre></div>`;
  }
  return h + chartsBlock(st) + incidentsBlock(a) + detailsBlock(a);
}

function renderDetail() {
  const a = agentById(selectedId);
  if (!a) { view = 'overview'; selectedId = null; renderOverview(); return; }
  const old = mainEl.querySelector('.d-logs');
  const scroll = old ? old.scrollTop : null;
  mainEl.innerHTML = `<div class="detail">${detailHTML(a)}</div>`;
  const log = mainEl.querySelector('.d-logs');
  if (log) log.scrollTop = scroll == null ? log.scrollHeight : scroll;
}

// ---------- compact widget ----------
function renderCompact() {
  const flat = allAgents();
  const down = flat.filter(isDown);
  const sys = systemInfo || {};
  const row = (a, extra = '') => `<div class="cx-row ${isDown(a) ? 'down' : ''}" data-agent="${esc(a.id)}" role="button" tabindex="0">${dot(stateOf(a))}<span class="cx-nm">${emojiOf(a)} ${esc(a.name)}</span>${extra}</div>`;
  const metrics = flat.filter((a) => statusOf(a).metric).slice(0, 5);
  let list = '';
  if (down.length) list += `<div class="cx-sec">Not answering</div>${down.map((a) => row(a)).join('')}`;
  if (metrics.length) list += `<div class="cx-sec">Metrics</div>${metrics.map((a) => row(a, `<span class="cx-mt">${esc(statusOf(a).metric)}</span>`)).join('')}`;
  const bar = (label, text, pct, cls) => `<div class="cx-r"><div class="cx-rt"><span>${label}</span><span>${text}</span></div><div class="res-bar"><div class="res-fill ${cls}" style="width:${pct}%"></div></div></div>`;
  $('#compact').innerHTML = `<div class="cx-head"><img class="cx-logo" src="../../assets/logo.svg" alt=""><span class="cx-title">Agent Hub</span>
      <button class="cx-exp" id="cx-expand" title="Back to the full window">${ic('maximize')}</button></div>
    <div class="cx-health ${down.length ? 'bad' : 'ok'}"><span class="cx-badge">${ic(down.length ? 'alert' : 'check')}</span>
      <div class="cx-htx"><div class="cx-t">${down.length ? `${down.length} not answering` : 'Everything is running'}</div><div class="cx-s">${flat.filter(isActive).length} running · ${flat.length} total</div></div></div>
    <div class="cx-res">${bar('CPU', sys.cpu == null ? '…' : `${sys.cpu}%`, Math.min(100, sys.cpu || 0), 'cpu')}
      ${bar('RAM', sys.ramTotal ? `${sys.ramUsed.toFixed(1)} / ${sys.ramTotal.toFixed(0)} GB` : '…', sys.ramTotal ? Math.round((sys.ramUsed / sys.ramTotal) * 100) : 0, 'ram')}</div>
    <div class="cx-list">${list}</div>`;
}

function toggleCompact() {
  compact = !compact;
  document.documentElement.dataset.mode = compact ? 'compact' : 'full';
  render();
  api.setCompact(compact);
}

// ---------- render ----------
function renderMain() { if (view === 'agent') renderDetail(); else renderOverview(); }
function render() {
  if (compact) { renderCompact(); return; }
  renderMain();
  renderSidebar();
  updateNotifyBadge();
}

function flashSwitch() { mainEl.classList.add('switch'); setTimeout(() => mainEl.classList.remove('switch'), 240); }
function showOverview() {
  view = 'overview'; selectedId = null; kbIndex = -1; pendingAction = null; mainEl.scrollTop = 0;
  render(); flashSwitch();
}
function selectAgent(id) {
  if (!agentById(id)) return;
  if (compact) toggleCompact();
  if (selectedId !== id) { detailRange = 'now'; detailSeries = null; openLogsId = null; pendingAction = null; }
  view = 'agent'; selectedId = id; mainEl.scrollTop = 0;
  kbIndex = visibleAgents().findIndex((a) => a.id === id);
  render(); flashSwitch();
}

// ---------- toast ----------
let toastTimer = null;
function toast(msg) {
  const t = $('#toast');
  t.textContent = msg;
  t.classList.remove('hidden');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.add('hidden'), 2600);
}
const fail = (res) => { if (!res.cancelled) toast(`⚠ ${res.msg || 'Something went wrong'}`); };

// ---------- overlays ----------
let closeTop = null; // closes the open overlay, used by Escape
function overlay(cls, html, { onClick, onClose } = {}) {
  if (closeTop) closeTop();
  const ov = document.createElement('div');
  ov.className = `help-overlay ${cls}`;
  ov.setAttribute('role', 'dialog');
  ov.setAttribute('aria-modal', 'true');
  ov.innerHTML = html;
  const close = () => { ov.remove(); if (closeTop === close) closeTop = null; if (onClose) onClose(); };
  ov.addEventListener('click', (e) => {
    if (e.target === ov || e.target.closest('[data-close]')) { close(); return; }
    if (onClick) onClick(e, close);
  });
  document.body.appendChild(ov);
  closeTop = close;
  return { ov, close };
}
const overlayHead = (icon, title) => `<div class="help-head"><span>${icon ? ic(icon) : ''} ${title}</span><button class="icon-btn" data-close title="Close">${ic('x')}</button></div>`;

function confirmDialog(title, text, yes, onConfirm) {
  overlay('confirm-ov', `<div class="confirm-box"><div class="cf-title">${esc(title)}</div><div class="cf-text">${esc(text)}</div>
    <div class="cf-nav"><button class="btn" data-close>Cancel</button><button class="btn stop" data-yes>${esc(yes)}</button></div></div>`,
  { onClick: (e, close) => { if (e.target.closest('[data-yes]')) { close(); onConfirm(); } } });
}

// ---------- editor ----------
const FIELDS = [
  { k: 'name', label: 'Name', ph: 'News Scout' },
  { k: 'emoji', label: 'Emoji', ph: '🛰' },
  { k: 'subtitle', label: 'Subtitle', ph: 'Collects articles from RSS feeds' },
  { k: 'id', label: 'ID', ph: 'made from the name' },
  { k: 'url', label: 'URL', ph: 'http://localhost:4100' },
  { k: 'launchLabel', label: 'launchd label', ph: 'com.example.news-scout', only: 'service' },
  { k: 'port', label: 'Port', ph: '4100', only: 'service' },
  { k: 'folder', label: 'Folder', ph: '~/agents/news-scout' },
  { k: 'log', label: 'Log file', ph: '~/agents/news-scout/out.log' },
  { k: 'run', label: 'Command for Terminal', ph: 'cd ~/agents/news-scout && ./run.sh' },
  { k: 'auth', label: 'Login (saved as plain text)', ph: 'user / password' },
  { k: 'dependsOn', label: 'Depends on (ids, comma separated)', ph: 'vector-store, local-model' }
];
let editingId = null;
let editorExtra = {};  // values of a found service that the form does not show
let deleteArmed = false;

function openEditor(agent) {
  const a = agent || {};
  editingId = agent && agent.group ? agent.id : null; // a found launchd job is a new agent
  editorExtra = !editingId && a.plist ? { plist: a.plist } : {};
  deleteArmed = false;
  const groups = (registry.groups || []).map((g) => g.title);
  const current = a.group || (view === 'agent' && (agentById(selectedId) || {}).group) || groups[0] || 'My agents';
  const val = (k) => (Array.isArray(a[k]) ? a[k].join(', ') : a[k] == null ? '' : a[k]);
  const type = a.type || 'service';
  $('#editor-title').textContent = editingId ? `Edit ${a.name}` : 'New agent';
  $('#editor-body').innerHTML = `
    <div class="fld"><label for="f-type">Type</label><select id="f-type">${Object.entries(F.TYPE_LABEL).map(([v, l]) => `<option value="${v}" ${type === v ? 'selected' : ''}>${l}</option>`).join('')}</select></div>
    <div class="fld"><label for="f-group">Group</label><input id="f-group" list="group-list" value="${esc(current)}" spellcheck="false"><datalist id="group-list">${groups.map((g) => `<option value="${esc(g)}">`).join('')}</datalist></div>
    ${FIELDS.map((f) => `<div class="fld" ${f.only ? `data-only="${f.only}"` : ''}><label for="f-${f.k}">${f.label}</label><input id="f-${f.k}" value="${esc(val(f.k))}" placeholder="${esc(f.ph)}" spellcheck="false" autocomplete="off"></div>`).join('')}
    <div class="fld"><label for="f-notes">Notes</label><textarea id="f-notes" rows="2">${esc(val('notes'))}</textarea></div>
    <div class="fld"><label for="f-metric">Metric (JSON, optional)</label><textarea id="f-metric" rows="2" spellcheck="false" placeholder='{"type":"sqlite","db":"~/agents/data.db","query":"SELECT count(*) FROM items"}'>${esc(a.metric ? JSON.stringify(a.metric) : '')}</textarea></div>
    <label class="fld-check" data-only="service"><input type="checkbox" id="f-periodic" ${a.schedule === 'periodic' ? 'checked' : ''}><span>${ic('clock')} Runs on a schedule <small>(healthy between runs)</small></span></label>
    <label class="fld-check" data-only="service"><input type="checkbox" id="f-autoheal" ${a.autoheal ? 'checked' : ''}><span>${ic('wrench')} Restart automatically when it goes down</span></label>`;
  const syncType = () => $('#editor-body').querySelectorAll('[data-only]').forEach((el) => el.classList.toggle('hidden', el.dataset.only !== $('#f-type').value));
  $('#f-type').addEventListener('change', syncType);
  syncType();
  const del = $('#editor-delete');
  del.classList.toggle('hidden', !editingId);
  del.innerHTML = `${ic('trash')} Delete`;
  $('#editor').classList.remove('hidden');
  $('#f-name').focus();
}
function closeEditor() { editingId = null; $('#editor').classList.add('hidden'); }

async function saveEditor() {
  const get = (k) => $(`#f-${k}`).value.trim();
  const type = get('type');
  const name = get('name');
  if (!name) { toast('⚠ Enter a name'); $('#f-name').focus(); return; }
  const id = get('id') || F.slug(name);
  if (!id) { toast('⚠ Enter an ID in latin letters'); $('#f-id').focus(); return; }
  // Start from the saved agent, so fields this form does not know survive an edit.
  const { group: _group, ...agent } = editingId ? agentById(editingId) || {} : editorExtra;
  Object.assign(agent, { id, name, type });
  for (const { k, only } of FIELDS) {
    if (k === 'id' || k === 'name') continue;
    const v = only && only !== type ? '' : get(k);
    if (!v) { delete agent[k]; continue; }
    if (k === 'port') {
      if (!/^\d+$/.test(v)) { toast('⚠ The port must be a number'); return; }
      agent.port = Number(v);
    } else if (k === 'dependsOn') agent.dependsOn = v.split(',').map((x) => x.trim()).filter(Boolean);
    else agent[k] = v;
  }
  const flag = (key, on, value) => { if (on && type === 'service') agent[key] = value; else delete agent[key]; };
  flag('schedule', $('#f-periodic').checked, 'periodic');
  flag('autoheal', $('#f-autoheal').checked, true);
  if (get('notes')) agent.notes = get('notes'); else delete agent.notes;
  if (get('metric')) {
    try { agent.metric = JSON.parse(get('metric')); } catch { toast('⚠ The metric is not valid JSON'); return; }
  } else delete agent.metric;

  const res = await api.upsertAgent({ agent, groupTitle: get('group'), originalId: editingId });
  if (!res.ok) { fail(res); return; }
  registry = res.reg;
  if (editingId && selectedId === editingId) selectedId = id;
  toast(editingId ? 'Saved' : 'Agent added');
  closeEditor();
  render();
  refreshDiscovery();
}

async function deleteAgent() {
  if (!deleteArmed) { deleteArmed = true; $('#editor-delete').textContent = 'Really delete?'; return; }
  const res = await api.deleteAgent(editingId);
  if (!res.ok) { fail(res); return; }
  registry = res.reg;
  eventsList = await api.eventsAll();
  closeEditor();
  toast('Agent deleted from the registry');
  render();
  refreshDiscovery();
}

// ---------- launchd services that are not in the registry ----------
async function refreshDiscovery() {
  try { discovered = await api.discoveryScan(); } catch { discovered = []; }
  const n = $('#add-badge');
  n.textContent = discovered.length > 99 ? '99+' : String(discovered.length);
  n.classList.toggle('hidden', !discovered.length);
}

function showDiscovery() {
  const items = discovered.map((d) => `<div class="disc-item"><div class="disc-main">${dot(d.running ? 'running' : 'idle')}<div class="disc-meta">
      <div class="disc-label">${esc(d.label)}</div>
      ${d.workingDir ? `<div class="disc-sub">${ic('folder')} ${esc(d.workingDir)}</div>` : ''}
      ${d.program ? `<div class="disc-prog"><code>${esc(d.program)}</code></div>` : ''}</div></div>
    <button class="btn primary" data-import="${esc(d.label)}">${ic('plus')} Add</button></div>`).join('');
  overlay('disc-overlay', `<div class="help-card disc-card">${overlayHead('search', `Found in launchd: ${discovered.length}`)}
    <div class="help-body"><p class="help-lead">${discovered.length ? 'These services from ~/Library/LaunchAgents are not in Agent Hub yet. Add the ones you want to watch.' : 'No other services were found in ~/Library/LaunchAgents.'}</p><div class="disc-list">${items}</div></div>
    <div class="help-foot"><button class="btn" data-manual>${ic('pencil')} Enter by hand</button><span class="spacer"></span><button class="btn" data-close>Close</button></div></div>`, {
    onClick: (e, close) => {
      if (e.target.closest('[data-manual]')) { close(); openEditor(null); return; }
      const b = e.target.closest('[data-import]');
      if (!b) return;
      const d = discovered.find((x) => x.label === b.dataset.import);
      close();
      const words = d.label.split('.').at(-1).replace(/[-_]+/g, ' ');
      openEditor({
        id: F.slug(d.label), name: words.charAt(0).toUpperCase() + words.slice(1), type: 'service',
        launchLabel: d.label, plist: d.plist, folder: d.workingDir, log: d.log, schedule: d.periodic ? 'periodic' : undefined
      });
    }
  });
}

// ---------- events ----------
function markEventsSeen() {
  if (eventsList.length) lastSeenEventAt = Math.max(lastSeenEventAt, eventsList[0].at);
  store.set('seen', String(lastSeenEventAt));
}
function updateNotifyBadge() {
  const unread = eventsList.filter((e) => e.at > lastSeenEventAt).length;
  const b = $('#notify-badge');
  b.textContent = unread > 99 ? '99+' : String(unread);
  b.classList.toggle('hidden', !unread);
  $('#notify').classList.toggle('off', !settings.notify);
  $('#notify').title = settings.notify ? 'Events' : 'Events (notifications are off)';
}

let eventFilter = 'all';
function showEvents() {
  markEventsSeen();
  updateNotifyBadge();
  const FILTERS = [['all', 'All'], ['down', 'Down'], ['up', 'Recovered'], ['heal', 'Restarts'], ['stall', 'Stalled']];
  const { ov } = overlay('notif-overlay', `<div class="help-card notif-card">${overlayHead('bell', 'Events')}
    <div class="help-body"><div class="nf-controls"><div class="range-seg" id="nf-filter"></div><button class="btn" id="nf-mute"></button></div><div class="ev-list" id="nf-list"></div></div></div>`, {
    onClick: async (e, close) => {
      if (e.target.closest('#nf-mute')) { settings = await api.settingsSet({ notify: !settings.notify }); updateNotifyBadge(); paint(); return; }
      const f = e.target.closest('[data-f]');
      if (f) { eventFilter = f.dataset.f; paint(); return; }
      const row = e.target.closest('.ev-row');
      if (row) { close(); selectAgent(row.dataset.agent); }
    }
  });
  function paint() {
    const list = eventsList.filter((e) => eventFilter === 'all' || e.kind === eventFilter);
    ov.querySelector('#nf-filter').innerHTML = FILTERS.map(([k, l]) => `<button data-f="${k}" class="${k === eventFilter ? 'on' : ''}">${l} ${k === 'all' ? eventsList.length : eventsList.filter((e) => e.kind === k).length}</button>`).join('');
    ov.querySelector('#nf-mute').innerHTML = `${ic('bell')} Notifications ${settings.notify ? 'on' : 'off'}`;
    ov.querySelector('#nf-list').innerHTML = list.map((e) => eventRow(e, F.when(e.at))).join('') || '<div class="empty">No events of this kind</div>';
  }
  paint();
}

// ---------- help and tour ----------
function showHelp(intro) {
  const legend = [['running', 'Running or online'], ['sleeping', 'Sleeping: scheduled, last run was fine'], ['ready', 'Ready: script or folder is in place'],
    ['degraded', 'Degraded: port is silent or last run failed'], ['stopped', 'Stopped, down or folder missing'], ['idle', 'No data yet']];
  overlay('', `<div class="help-card">${overlayHead(intro ? '' : 'help', intro ? 'Welcome to Agent Hub' : 'How it works')}
    <div class="help-body">
      <p class="help-lead">One window for the agents, services and scripts that run on your Mac.</p>
      <div class="help-sec">Colours</div>
      <div class="legend">${legend.map(([s, l]) => `<span class="lg">${dot(s)}${l}</span>`).join('')}</div>
      <div class="help-sec">Good to know</div>
      <ul class="help-list">
        <li>Closing the window keeps Agent Hub in the menu bar, where it goes on checking.</li>
        <li>Stop and Restart always ask first.</li>
        <li>Commands from the registry run only after you have seen and allowed them.</li>
        <li>Your list of agents lives in one file, <b>registry.json</b>. It stays on this Mac.</li>
      </ul>
      <div class="help-sec">Keys</div>
      <div class="keys"><span><kbd>⌘K</kbd> commands</span><span><kbd>⌘N</kbd> add</span><span><kbd>⌘R</kbd> refresh</span><span><kbd>⌘F</kbd> find</span><span><kbd>⌥⌘A</kbd> show or hide from anywhere</span></div>
    </div>
    <div class="help-foot">${allAgents().length ? `<button class="btn" data-tour-start>${ic('sparkles')} Take the tour</button>` : ''}<span class="spacer"></span><button class="btn primary" data-close>${intro ? 'Get started' : 'Close'}</button></div></div>`, {
    onClick: (e, close) => { if (e.target.closest('[data-tour-start]')) { close(); startTour(); } },
    onClose: () => { if (!settings.introSeen) api.settingsSet({ introSeen: true }).then((s) => { settings = s; }); }
  });
}

const TOUR = [
  { sel: '#sidebar', title: 'Your agents', text: 'Every agent with its status, sorted by group. Click one to open it.', side: 'right' },
  { sel: '.hero', title: 'Health at a glance', text: 'What works and what does not. One button restarts everything that is down.', side: 'bottom' },
  { sel: '.metric-grid', title: 'Live metrics', text: 'A number from a database or a command, with its trend. Point at a card for quick actions.', side: 'top' },
  { sel: '.search-wrap', title: 'Search and commands', text: 'Filter the list here, or press ⌘K to do anything from the keyboard.', side: 'bottom' },
  { sel: '#compact-btn', title: 'Compact mode', text: 'A small window that stays on top of the others.', side: 'bottom' },
  { sel: '#settings', title: 'Settings', text: 'Notifications, Telegram alerts, theme and refresh interval.', side: 'bottom' }
];
let tour = null; // { el, i, steps }
function startTour() {
  showOverview();
  const steps = TOUR.filter((s) => $(s.sel));
  const el = document.createElement('div');
  el.className = 'tour-overlay';
  el.innerHTML = `<div class="tour-spot"></div><div class="tour-card"><div class="tour-step"></div><div class="tour-title"></div><div class="tour-text"></div>
    <div class="tour-nav"><button data-tour="skip" class="tour-skip">Skip</button><span class="sp"></span><button data-tour="back" class="btn">Back</button><button data-tour="next" class="btn primary">Next</button></div></div>`;
  document.body.appendChild(el);
  tour = { el, i: 0, steps };
  el.addEventListener('click', (e) => {
    const b = e.target.closest('[data-tour]');
    if (!b) return;
    tour.i += b.dataset.tour === 'back' ? -1 : 1;
    if (b.dataset.tour === 'skip' || tour.i >= steps.length) endTour(); else paintTour();
  });
  paintTour();
}
function endTour() { if (tour) { tour.el.remove(); tour = null; } }
function paintTour() {
  const { el, i, steps } = tour;
  const step = steps[i];
  const target = $(step.sel);
  if (!target) { endTour(); return; }
  target.scrollIntoView({ block: 'nearest' });
  const r = target.getBoundingClientRect();
  Object.assign(el.querySelector('.tour-spot').style, { left: `${r.left - 8}px`, top: `${r.top - 8}px`, width: `${r.width + 16}px`, height: `${r.height + 16}px` });
  el.querySelector('.tour-step').textContent = `${i + 1} of ${steps.length}`;
  el.querySelector('.tour-title').textContent = step.title;
  el.querySelector('.tour-text').textContent = step.text;
  el.querySelector('[data-tour="next"]').textContent = i === steps.length - 1 ? 'Done' : 'Next';
  el.querySelector('[data-tour="back"]').style.visibility = i ? 'visible' : 'hidden';
  const pos = step.side === 'right' ? [r.right + 16, r.top] : step.side === 'top' ? [r.left, r.top - 196] : [r.left, r.bottom + 16];
  const card = el.querySelector('.tour-card');
  card.style.left = `${Math.max(14, Math.min(pos[0], innerWidth - 314))}px`;
  card.style.top = `${Math.max(14, Math.min(pos[1], innerHeight - 210))}px`;
}

// ---------- settings ----------
function applyTheme(t) { document.documentElement.dataset.theme = t === 'light' ? 'light' : 'dark'; }
const buildReport = () => F.report({ registry, statuses, system: systemInfo });
async function copyReport() { await api.copy(buildReport()); toast('Report copied'); }

async function showSettings() {
  settings = await api.settingsGet();
  const s = settings;
  const check = (key, label, disabled) => `<label class="set-row"><span>${label}</span><input type="checkbox" data-set="${key}" ${s[key] ? 'checked' : ''} ${disabled ? 'disabled' : ''}></label>`;
  const select = (key, options) => `<select data-set="${key}">${options.map(([v, l]) => `<option value="${v}" ${s[key] === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`;
  const withCurrent = (list, key) => [...new Set([...list, s[key]])].sort((a, b) => a - b);
  const hours = Array.from({ length: 24 }, (_, h) => [h, `${String(h).padStart(2, '0')}:00`]);
  const { ov } = overlay('settings-overlay', `<div class="help-card">${overlayHead('settings', 'Settings')}<div class="help-body">
    <div class="set-row"><span>Theme</span><div class="seg" id="set-theme"><button data-t="dark">Dark</button><button data-t="light">Light</button></div></div>
    ${check('notify', 'Notify me when something goes down')}
    ${check('sound', 'Play a sound with notifications')}
    ${check('shortcuts', 'Global shortcuts: ⌥⌘A window, ⌥⌘K commands')}
    ${check('autoLaunch', `Open at login${s.canAutoLaunch ? '' : ' (installed app only)'}`, !s.canAutoLaunch)}
    <label class="set-row"><span>Refresh every</span>${select('pollSec', withCurrent([10, 20, 30, 60], 'pollSec').map((v) => [v, `${v} s`]))}</label>
    <div class="set-sec">Telegram alerts</div>
    <p class="set-note">Optional. Sends agent names and their state through your own bot. The token is saved on this Mac as plain text that only your user can read.</p>
    ${check('tgEnabled', 'Send alerts to Telegram')}
    <div class="set-field"><label for="tg-token">Bot token</label><input type="password" id="tg-token" placeholder="${s.tgTokenSet ? 'saved, type to replace' : '123456:ABC-DEF…'}" autocomplete="off" spellcheck="false"></div>
    <div class="set-field"><label for="tg-chat">Chat ID</label><input type="text" id="tg-chat" value="${esc(s.tgChatId)}" placeholder="123456789" autocomplete="off" spellcheck="false"></div>
    <label class="set-row"><span>Alert when down for</span>${select('tgDelayMin', withCurrent([0, 1, 3, 5, 10, 30], 'tgDelayMin').map((v) => [v, v ? `${v} min` : 'no delay']))}</label>
    <div class="set-row"><span>Quiet hours</span><span class="set-inline">${select('tgQuietFrom', hours)} to ${select('tgQuietTo', hours)}</span></div>
    ${check('tgDigest', 'Daily summary')}
    <label class="set-row"><span>Summary time</span>${select('tgDigestHour', hours)}</label>
    <div class="set-actions"><button class="btn" id="tg-test">Send a test</button><button class="btn ${s.tgTokenSet ? '' : 'hidden'}" id="tg-forget">Remove token</button></div>
    <div class="set-sec">Registry and safety</div>
    <div class="set-row"><span>Commands you always allow: <b id="approved">${s.approvedCommands}</b></span><button class="btn" id="trust-clear">Reset</button></div>
    <div class="set-actions"><button class="btn" id="reg-open">${ic('folder')} Show registry file</button><button class="btn" id="demo-toggle">${ic('sparkles')} ${demo ? 'Leave the demo' : 'Open the demo'}</button></div>
    <div class="set-sec">Report</div>
    <div class="set-actions"><button class="btn" id="rep-copy">${ic('copy')} Copy report</button><button class="btn" id="rep-save">${ic('file')} Save…</button></div>
    <div class="set-about">Agent Hub ${esc(version)} · MIT License</div></div></div>`);

  const paintTheme = () => ov.querySelectorAll('[data-t]').forEach((b) => b.classList.toggle('on', b.dataset.t === settings.theme));
  paintTheme();
  const save = async (patch) => {
    settings = await api.settingsSet(patch);
    updateNotifyBadge();
    if (settings.rejected.length) toast(settings.rejected.includes('tgToken') ? '⚠ This does not look like a bot token' : '⚠ This does not look like a chat ID');
    ov.querySelector('#tg-forget').classList.toggle('hidden', !settings.tgTokenSet);
    return !settings.rejected.length;
  };
  const saveToken = async () => {
    const el = ov.querySelector('#tg-token');
    if (!el.value.trim()) return true;
    if (!(await save({ tgToken: el.value }))) return false;
    el.value = ''; el.placeholder = 'saved, type to replace';
    return true;
  };
  ov.addEventListener('change', (e) => {
    const key = e.target.dataset.set;
    if (key) save({ [key]: e.target.type === 'checkbox' ? e.target.checked : Number(e.target.value) });
    else if (e.target.id === 'tg-token') saveToken();
    else if (e.target.id === 'tg-chat') save({ tgChatId: e.target.value });
  });
  ov.addEventListener('click', async (e) => {
    const b = e.target.closest('button');
    if (!b) return;
    if (b.dataset.t) { applyTheme(b.dataset.t); await save({ theme: b.dataset.t }); paintTheme(); }
    else if (b.id === 'tg-test') {
      if (!(await saveToken()) || !(await save({ tgChatId: ov.querySelector('#tg-chat').value }))) return;
      b.disabled = true;
      const r = await api.telegramTest();
      b.disabled = false;
      toast(r.ok ? 'Sent to Telegram' : `⚠ Not sent: ${r.msg}`);
    } else if (b.id === 'tg-forget') { await save({ tgToken: '', tgEnabled: false }); ov.querySelector('[data-set="tgEnabled"]').checked = false; ov.querySelector('#tg-token').placeholder = '123456:ABC-DEF…'; toast('Token removed'); }
    else if (b.id === 'trust-clear') { settings = await api.clearApprovals(); ov.querySelector('#approved').textContent = '0'; toast('Agent Hub will ask again before every command'); }
    else if (b.id === 'reg-open') api.openRegistry();
    else if (b.id === 'demo-toggle') api.setDemo(!demo);
    else if (b.id === 'rep-copy') copyReport();
    else if (b.id === 'rep-save') { const r = await api.reportSave(buildReport()); if (r.ok) toast(`Saved ${r.name}`); else if (r.msg) fail(r); }
  });
}

// ---------- command palette ----------
function showPalette() {
  if (compact) toggleCompact();
  const theme = (t) => async () => { applyTheme(t); settings = await api.settingsSet({ theme: t }); };
  const COMMANDS = [
    ['grid', 'Overview', showOverview], ['plus', 'Add an agent', () => openEditor(null)],
    ['search', 'Find launchd services', async () => { await refreshDiscovery(); showDiscovery(); }],
    ['refresh', 'Refresh statuses', refresh], ['panel-bottom', 'Compact mode', toggleCompact],
    ['bell', 'Events', showEvents], ['settings', 'Settings', showSettings],
    ['folder', 'Show registry file', () => api.openRegistry()], ['copy', 'Copy report', copyReport],
    ['moon', 'Dark theme', theme('dark')], ['sun', 'Light theme', theme('light')],
    ['sparkles', demo ? 'Leave the demo' : 'Open the demo', () => api.setDemo(!demo)],
    ['help', 'How it works', () => showHelp(false)]
  ];
  let items = [], sel = 0;
  const { ov, close } = overlay('palette-overlay', `<div class="palette"><input id="pal-input" class="pal-input" placeholder="Search agents and commands…" spellcheck="false" autocomplete="off">
    <div id="pal-list" class="pal-list"></div><div class="pal-foot"><span>↑↓ select</span><span>↵ open</span><span>esc close</span></div></div>`,
  { onClick: (e) => { const it = e.target.closest('[data-i]'); if (it) go(items[Number(it.dataset.i)]); } });
  const input = ov.querySelector('#pal-input');
  const box = ov.querySelector('#pal-list');
  const go = (it) => { if (it) { close(); it.run(); } };
  function build() {
    const q = input.value.trim().toLowerCase();
    const agents = allAgents().filter((a) => [a.name, a.subtitle, a.id, a.group].join(' ').toLowerCase().includes(q)).map((a) => ({
      run: () => selectAgent(a.id),
      html: `<span class="pi-emoji">${emojiOf(a)}</span><span class="pi-name">${esc(a.name)}</span><span class="pi-grp">${esc(a.group)}</span>${dot(stateOf(a))}`
    }));
    const cmds = COMMANDS.filter(([, l]) => l.toLowerCase().includes(q)).map(([icon, l, run]) => ({ run, html: `<span class="pi-cmd">${ic(icon)}</span><span class="pi-name">${l}</span>` }));
    items = [...agents, ...cmds];
    sel = Math.max(0, Math.min(sel, items.length - 1));
    const rows = (list, from) => list.map((it, i) => `<div class="pal-item ${from + i === sel ? 'sel' : ''}" data-i="${from + i}">${it.html}</div>`).join('');
    box.innerHTML = (agents.length ? `<div class="pal-sec">Agents</div>${rows(agents, 0)}` : '') + (cmds.length ? `<div class="pal-sec">Commands</div>${rows(cmds, agents.length)}` : '')
      || '<div class="pal-empty">Nothing found</div>';
    const el = box.querySelector('.sel');
    if (el) el.scrollIntoView({ block: 'nearest' });
  }
  input.addEventListener('input', () => { sel = 0; build(); });
  input.addEventListener('keydown', (e) => {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); sel += e.key === 'ArrowDown' ? 1 : -1; build(); }
    else if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); go(items[sel]); }
  });
  build();
  input.focus();
}

// ---------- actions ----------
async function refresh() {
  registry = await api.getRegistry();
  statuses = await api.refreshNow();
  lastUpdate = Date.now();
  render();
  toast('Statuses refreshed');
}

async function restartAllDown() {
  const list = allAgents().filter((a) => isDown(a) && controllable(a));
  toast(`Restarting ${F.count(list.length, 'service', 'services')}…`);
  const failed = [];
  for (const a of list) { const r = await api.action(a.id, 'restart'); if (!r.ok) failed.push(a.name); }
  toast(failed.length ? `⚠ Not restarted: ${failed.join(', ')}` : 'Restart sent, checking…');
}

async function runAction(btn) {
  const { act, id } = btn.dataset;
  if (act === 'cancel') { pendingAction = null; renderMain(); return; }
  if (btn.dataset.danger && !(pendingAction && pendingAction.id === id && pendingAction.act === act)) { pendingAction = { id, act }; renderMain(); return; }
  pendingAction = null;
  if (act === 'logs' && openLogsId === id) { openLogsId = null; renderMain(); return; }
  btn.disabled = true;
  const res = await api.action(id, act === 'logs-refresh' ? 'logs' : act);
  btn.disabled = false;
  if (!res.ok) { fail(res); renderMain(); return; }
  if (act.startsWith('logs')) { openLogsId = id; logsText = res.log; renderMain(); return; }
  toast(res.msg || 'Done');
  renderMain();
}

mainEl.addEventListener('click', async (e) => {
  const hit = (sel) => e.target.closest(sel);
  let el;
  if (hit('[data-add-agent]')) openEditor(null);
  else if (hit('[data-scan]')) { await refreshDiscovery(); showDiscovery(); }
  else if ((el = hit('[data-demo]'))) api.setDemo(true);
  else if (hit('[data-open-registry]')) api.openRegistry();
  else if (hit('[data-heal-all]')) {
    const n = allAgents().filter((a) => isDown(a) && controllable(a)).length;
    confirmDialog('Restart everything that is down?', `${F.count(n, 'service', 'services')} will be stopped and started again.`, 'Restart', restartAllDown);
  } else if ((el = hit('[data-range]'))) {
    detailRange = el.dataset.range;
    if (detailRange !== 'now') detailSeries = await api.seriesGet(selectedId);
    renderMain();
  } else if ((el = hit('[data-copy-auth]'))) { if (await api.copyAuth(el.dataset.copyAuth)) toast('Login copied'); }
  else if ((el = hit('[data-copy]'))) { await api.copy(el.dataset.copy); toast('Copied'); }
  else if (hit('[data-all-events]')) showEvents();
  else if ((el = hit('[data-edit]'))) openEditor(agentById(el.dataset.edit));
  else if ((el = hit('button[data-act]'))) runAction(el);
  else if ((el = hit('[data-agent]'))) selectAgent(el.dataset.agent);
});

$('#nav').addEventListener('click', (e) => {
  if (e.target.closest('[data-nav]')) { showOverview(); return; }
  const el = e.target.closest('[data-agent]');
  if (el) selectAgent(el.dataset.agent);
});
$('#side-foot').addEventListener('click', (e) => {
  if (e.target.closest('#sf-collapse')) toggleSidebar();
  else if (e.target.closest('#sf-filter')) { problemsOnly = !problemsOnly; kbIndex = -1; renderSidebar(); }
});
$('#compact').addEventListener('click', (e) => {
  if (e.target.closest('#cx-expand')) { toggleCompact(); return; }
  const row = e.target.closest('[data-agent]');
  if (row) selectAgent(row.dataset.agent);
});
$('#search').addEventListener('input', (e) => { filter = e.target.value.trim().toLowerCase(); kbIndex = -1; renderSidebar(); });
$('#add').addEventListener('click', () => { if (discovered.length) showDiscovery(); else openEditor(null); });
$('#refresh').addEventListener('click', refresh);
$('#notify').addEventListener('click', showEvents);
$('#compact-btn').addEventListener('click', toggleCompact);
$('#settings').addEventListener('click', showSettings);
$('#help').addEventListener('click', () => showHelp(false));
$('#demo-pill').addEventListener('click', () => api.setDemo(false));
$('#editor-close').addEventListener('click', closeEditor);
$('#editor-cancel').addEventListener('click', closeEditor);
$('#editor-save').addEventListener('click', saveEditor);
$('#editor-delete').addEventListener('click', deleteAgent);

// ---------- chart tooltip ----------
const tip = document.createElement('div');
tip.className = 'chart-tip';
document.body.appendChild(tip);
mainEl.addEventListener('mousemove', (e) => {
  const el = e.target.closest('.chart-wrap');
  if (!el) { tip.style.opacity = '0'; return; }
  const points = JSON.parse(el.dataset.points);
  const r = el.getBoundingClientRect();
  const x = (e.clientX - r.left) / r.width;
  const i = points.reduce((best, p, j) => (Math.abs(p[0] - x) < Math.abs(points[best][0] - x) ? j : best), 0);
  const back = points.length - 1 - i;
  const label = points[i][2] ? F.when(points[i][2]) : back ? F.count(back, 'check ago', 'checks ago') : 'now';
  tip.innerHTML = `<b>${points[i][1].toLocaleString('en-US')}${esc(el.dataset.unit)}</b><span> · ${esc(label)}</span>`;
  Object.assign(tip.style, { left: `${e.clientX}px`, top: `${r.top - 10}px`, opacity: '1' });
});
mainEl.addEventListener('mouseleave', () => { tip.style.opacity = '0'; });

// ---------- keyboard ----------
document.addEventListener('keydown', (e) => {
  const search = $('#search');
  const editorOpen = !$('#editor').classList.contains('hidden');
  if (e.key === 'Escape') {
    if (tour) endTour();
    else if (closeTop) closeTop();
    else if (editorOpen) closeEditor();
    else if (search.value) { search.value = ''; filter = ''; kbIndex = -1; search.blur(); renderSidebar(); }
    else if (view === 'agent' && !compact) showOverview();
    return;
  }
  const target = document.activeElement;
  if ((e.key === 'Enter' || e.key === ' ') && target && target.getAttribute('role') === 'button') { e.preventDefault(); target.click(); return; }
  if (editorOpen || closeTop || tour || compact) return;
  const list = visibleAgents();
  if ((e.key === 'ArrowDown' || e.key === 'ArrowUp') && list.length) {
    e.preventDefault();
    kbIndex = e.key === 'ArrowDown' ? Math.min(list.length - 1, kbIndex + 1) : Math.max(0, kbIndex - 1);
    renderSidebar();
    const el = $('#nav .kbfocus');
    if (el) el.scrollIntoView({ block: 'nearest' });
  } else if (e.key === 'Enter' && list.length && (kbIndex >= 0 || target === search)) selectAgent(list[Math.max(0, kbIndex)].id);
});

// ---------- updates from the main process ----------
api.onStatusPush(async (map) => {
  // the file may have been edited by hand since the last check
  registry = await api.getRegistry();
  statuses = map;
  lastUpdate = Date.now();
  if (view === 'agent' && detailRange !== 'now') detailSeries = await api.seriesGet(selectedId);
  render();
});
api.onEventsPush((list) => { eventsList = list; render(); });
api.onSystemPush((s) => { systemInfo = s; if (compact || view === 'overview') render(); });
api.onJumpAgent(selectAgent);
api.onMenuAction((name) => {
  const actions = {
    overview: showOverview, add: () => openEditor(null), settings: showSettings, palette: showPalette, sidebar: toggleSidebar,
    registry: () => api.openRegistry(), search: () => { $('#search').focus(); $('#search').select(); }
  };
  if (compact) toggleCompact();
  if (actions[name]) actions[name]();
});

async function boot() {
  applySidebar();
  const [info, reg, events, sys, conf] = await Promise.all([api.appInfo(), api.getRegistry(), api.eventsAll(), api.systemGet(), api.settingsGet()]);
  ({ demo, version } = info);
  registry = reg; eventsList = events; systemInfo = sys; settings = conf;
  lastSeenEventAt = demo ? 0 : Number(store.get('seen')) || 0;
  $('#demo-pill').classList.toggle('hidden', !demo);
  applyTheme(settings.theme);
  render();
  if (!settings.introSeen) showHelp(true);
  statuses = await api.statusAll();
  lastUpdate = Date.now();
  render();
  refreshDiscovery();
}
boot();
