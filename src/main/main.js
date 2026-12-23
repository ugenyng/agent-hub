'use strict';
const fs = require('fs');
const path = require('path');
const { app, BrowserWindow, Tray, Menu, Notification, nativeImage, globalShortcut, powerMonitor, screen, session: electronSession } = require('electron');
const { RegistryStore, flatten } = require('./registry');
const { TrustStore } = require('./trust');
const { Settings } = require('./settings');
const { History } = require('./history');
const { Monitor } = require('./monitor');
const { DOWN } = require('./status');
const { createRealProvider } = require('./realProvider');
const { createDemoProvider, seedDemoHistory } = require('./demo');
const { registerIpc } = require('./ipc');
const telegram = require('./telegram');

// A separate data folder for tests and experiments.
if (process.env.AGENT_HUB_DATA_DIR) app.setPath('userData', path.resolve(process.env.AGENT_HUB_DATA_DIR));
const IN_BACKGROUND = process.env.AGENT_HUB_BACKGROUND === '1'; // tests: do not steal the focus
const ROOT = path.join(__dirname, '..', '..');
const ASSETS = path.join(ROOT, 'assets');
const DEFAULT_SIZE = { width: 1160, height: 760 };

let win = null;
let tray = null;
let session = null;      // { registry, trust, settings, history, provider, monitor }
let pollTimer = null;
let quitting = false;
let compact = false;
let fullBounds = null;
let downAgents = [];

const send = (channel, ...args) => { if (win && !win.isDestroyed()) win.webContents.send(channel, ...args); };

// ---------- session: real data or the demo ----------
function buildSession(demo) {
  const dir = app.getPath('userData');
  if (!demo) {
    const trust = new TrustStore(path.join(dir, 'approved-commands.json'));
    return {
      registry: new RegistryStore(dir), trust,
      settings: new Settings(path.join(dir, 'settings.json')),
      history: new History(path.join(dir, 'history.json')).load(),
      provider: createRealProvider({ trust })
    };
  }
  // The demo has its own registry copy, reset on every start, and writes nothing else.
  const demoDir = path.join(dir, 'demo');
  fs.mkdirSync(demoDir, { recursive: true });
  const registry = new RegistryStore(demoDir);
  fs.writeFileSync(registry.file, fs.readFileSync(path.join(ROOT, 'examples', 'registry.example.json')));
  const saved = new Settings(path.join(dir, 'settings.json')).data;
  const settings = new Settings(null);
  Object.assign(settings.data, { theme: saved.theme, bounds: saved.bounds, introSeen: true });
  const history = new History(null);
  seedDemoHistory(history, flatten(registry.load()));
  const trust = new TrustStore(path.join(demoDir, 'approved-commands.json'));
  return { registry, trust, settings, history, provider: createDemoProvider() };
}

function startSession(demo) {
  clearTimeout(pollTimer);
  if (session) { session.monitor.removeAllListeners(); session.history.flush(); }
  const s = buildSession(demo);
  s.monitor = new Monitor({
    provider: s.provider, history: s.history, settings: s.settings,
    loadAgents: () => flatten(s.registry.load()),
    sendTelegram: (text) => telegram.send(s.settings.get('tgToken'), s.settings.get('tgChatId'), text)
      .then((r) => { if (!r.ok) console.error('telegram:', r.msg); })
  });
  s.monitor.on('statuses', (map, agents) => { send('status:push', map); updateBadges(map, agents); });
  s.monitor.on('events', (list) => send('events:push', list));
  s.monitor.on('system', (info) => send('system:push', info));
  s.monitor.on('alert', notify);
  session = s;
  applySettings({ shortcuts: true });
  if (win && !win.isDestroyed()) win.webContents.reload();
  pollNow().catch((e) => console.error('poll failed:', e.message));
}

// Often while the window is open, once a minute while it is hidden.
function schedulePoll(delay) {
  clearTimeout(pollTimer);
  const visible = win && !win.isDestroyed() && win.isVisible();
  const ms = delay || (visible ? session.settings.get('pollSec') * 1000 : 60000);
  pollTimer = setTimeout(() => { pollNow().catch((e) => console.error('poll failed:', e.message)); }, ms);
}

async function pollNow() {
  const s = session;
  try { return await s.monitor.refresh(); } finally { if (s === session && !quitting) schedulePoll(); }
}

// ---------- alerts outside the window ----------
function notify(a, kind, st) {
  if (kind === 'down' && app.dock) app.dock.bounce('informational');
  if (!session.settings.get('notify') || !Notification.isSupported()) return;
  const n = new Notification({
    title: kind === 'down' ? `${a.name} is down` : `${a.name} is back`,
    body: kind === 'down' ? (st.detail || []).join(', ') || 'The service stopped' : 'The service is running again',
    silent: !session.settings.get('sound')
  });
  n.on('click', () => { showWindow(); send('jump:agent', a.id); });
  n.show();
}

function updateBadges(map, agents) {
  downAgents = agents.filter((a) => map[a.id] && DOWN.has(map[a.id].state));
  const n = downAgents.length;
  if (app.dock) app.dock.setBadge(n ? String(n) : '');
  if (tray) {
    tray.setTitle(n ? ` ${n}` : '');
    tray.setToolTip(n ? `Agent Hub: ${n} not answering` : 'Agent Hub: everything is running');
  }
}

// ---------- window ----------
function savedBounds() {
  const b = session.settings.get('bounds');
  if (!b || ![b.x, b.y, b.width, b.height].every(Number.isFinite)) return DEFAULT_SIZE;
  // Forget the position if that display is gone.
  const visible = screen.getAllDisplays().some(({ workArea: d }) =>
    b.x < d.x + d.width - 100 && b.x + b.width > d.x + 100 && b.y >= d.y - 10 && b.y < d.y + d.height - 60);
  return visible ? b : { width: b.width, height: b.height };
}

let boundsTimer = null;
function rememberBounds() {
  clearTimeout(boundsTimer);
  boundsTimer = setTimeout(() => {
    if (!win || win.isDestroyed() || win.isMinimized() || win.isFullScreen() || compact) return;
    session.settings.set('bounds', win.getBounds());
  }, 500);
}

function setCompact(on) {
  if (!win || on === compact) return compact;
  if (on) {
    fullBounds = win.getBounds();
    compact = true;
    const { workArea } = screen.getDisplayMatching(fullBounds);
    win.setMinimumSize(300, 260);
    win.setAlwaysOnTop(true, 'floating');
    win.setBounds({ x: workArea.x + workArea.width - 380, y: workArea.y + 20, width: 360, height: 470 }, true);
  } else {
    compact = false;
    win.setAlwaysOnTop(false);
    win.setMinimumSize(900, 600);
    win.setBounds(fullBounds || DEFAULT_SIZE, true);
  }
  return compact;
}

function createWindow() {
  win = new BrowserWindow({
    ...savedBounds(),
    minWidth: 900, minHeight: 600,
    show: false,
    title: 'Agent Hub',
    titleBarStyle: 'hiddenInset',
    trafficLightPosition: { x: 14, y: 20 },
    backgroundColor: '#00000000',
    vibrancy: 'under-window',
    visualEffectState: 'active',
    webPreferences: { preload: path.join(__dirname, '..', 'preload.js'), contextIsolation: true, nodeIntegration: false, sandbox: true }
  });
  // The window shows one local page and nothing else.
  win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  win.webContents.on('will-navigate', (e) => e.preventDefault());
  win.webContents.on('console-message', (e) => { if (e.level === 'error') console.error('[window]', e.message); });
  win.webContents.on('render-process-gone', (_e, d) => { console.error('[window] crashed:', d.reason); if (!quitting) win.webContents.reload(); });
  win.webContents.on('did-start-loading', () => setCompact(false));
  win.loadFile(path.join(__dirname, '..', 'renderer', 'index.html'));

  win.on('resize', rememberBounds);
  win.on('move', rememberBounds);
  win.on('close', (e) => { if (!quitting) { e.preventDefault(); win.hide(); } }); // keeps monitoring in the menu bar
  win.on('show', () => pollNow().catch(() => {}));
  win.once('ready-to-show', () => { if (IN_BACKGROUND) win.showInactive(); else showWindow(); });
}

function showWindow() {
  if (!win) return;
  if (win.isMinimized()) win.restore();
  win.show();
  win.focus();
}
function toggleWindow() { if (win && win.isVisible() && win.isFocused()) win.hide(); else showWindow(); }

// ---------- menus and shortcuts ----------
const refreshItem = () => ({ label: 'Refresh Statuses', click: () => pollNow().catch(() => {}) });

function trayMenu() {
  const items = [{ label: 'Show Agent Hub', click: showWindow }, refreshItem()];
  if (downAgents.length) {
    items.push({ type: 'separator' }, { label: `Not answering: ${downAgents.length}`, enabled: false });
    for (const a of downAgents.slice(0, 12)) {
      items.push({ label: `${a.emoji || '•'}  ${a.name}`, click: () => { showWindow(); send('jump:agent', a.id); } });
    }
  }
  items.push({ type: 'separator' }, { label: 'Quit Agent Hub', role: 'quit' });
  return Menu.buildFromTemplate(items);
}

function buildMenus() {
  const act = (label, accelerator, name) => ({ label, accelerator, click: () => { showWindow(); send('menu:action', name); } });
  Menu.setApplicationMenu(Menu.buildFromTemplate([
    {
      role: 'appMenu',
      submenu: [
        { role: 'about' }, { type: 'separator' }, act('Settings…', 'Cmd+,', 'settings'), { type: 'separator' },
        { role: 'hide' }, { role: 'hideOthers' }, { role: 'unhide' }, { type: 'separator' }, { role: 'quit' }
      ]
    },
    { label: 'File', submenu: [act('Add Agent…', 'Cmd+N', 'add'), act('Show Registry File', undefined, 'registry'), { type: 'separator' }, { label: 'Close Window', accelerator: 'Cmd+W', click: () => win && win.hide() }] },
    { role: 'editMenu' },
    {
      label: 'View',
      submenu: [
        act('Overview', 'Cmd+1', 'overview'), act('Command Palette…', 'Cmd+K', 'palette'), act('Find Agent', 'Cmd+F', 'search'),
        { ...refreshItem(), accelerator: 'Cmd+R' }, act('Toggle Sidebar', 'Cmd+B', 'sidebar'),
        ...(app.isPackaged ? [] : [{ type: 'separator' }, { role: 'toggleDevTools' }])
      ]
    },
    { role: 'windowMenu' }
  ]));
  tray = new Tray(nativeImage.createFromPath(path.join(ASSETS, 'trayTemplate.png')));
  tray.setToolTip('Agent Hub');
  tray.on('click', toggleWindow);
  tray.on('right-click', () => tray.popUpContextMenu(trayMenu()));
}

function applySettings(patch) {
  if ('shortcuts' in patch && app.isReady()) {
    globalShortcut.unregisterAll();
    if (session.settings.get('shortcuts') && !IN_BACKGROUND) {
      globalShortcut.register('Alt+Command+A', toggleWindow);
      globalShortcut.register('Alt+Command+K', () => { showWindow(); send('menu:action', 'palette'); });
    }
  }
  if ('pollSec' in patch) schedulePoll();
}

// ---------- life cycle ----------
if (!app.requestSingleInstanceLock()) {
  app.quit();
} else {
  app.on('second-instance', showWindow);
  app.on('activate', showWindow);
  app.on('window-all-closed', () => {}); // stay in the menu bar
  app.on('before-quit', () => { quitting = true; clearTimeout(pollTimer); if (session) session.history.flush(); });
  app.on('will-quit', () => globalShortcut.unregisterAll());

  app.whenReady().then(() => {
    app.setAboutPanelOptions({ applicationName: 'Agent Hub', applicationVersion: app.getVersion(), version: '', copyright: '© 2026 Yevhenii Zubov. MIT License.' });
    electronSession.defaultSession.setPermissionRequestHandler((_wc, _permission, callback) => callback(false));
    registerIpc({ getSession: () => session, getWindow: () => win, startSession, pollNow, applySettings, setCompact });
    buildMenus();
    startSession(process.argv.includes('--demo'));
    createWindow();
    // After sleep the network needs a few seconds. Polling at once would raise false alarms.
    powerMonitor.on('suspend', () => clearTimeout(pollTimer));
    powerMonitor.on('resume', () => schedulePoll(20000));
  });
}
