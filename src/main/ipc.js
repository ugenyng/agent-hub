'use strict';
// Everything the window is allowed to ask for. The window never sends commands or
// paths to run: it sends an agent id, and the main process looks the rest up.
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { ipcMain, shell, clipboard, dialog, app } = require('electron');
const { BIN, run } = require('./exec');
const { expandHome } = require('./paths');
const { flatten } = require('./registry');
const telegram = require('./telegram');

const PAGE = pathToFileURL(path.join(__dirname, '..', 'renderer', 'index.html')).href;

function runInTerminal(command) {
  // The command travels as an argument, so AppleScript never parses it.
  const script = ['on run argv', 'tell application "Terminal"', 'activate', 'do script (item 1 of argv)', 'end tell', 'end run'];
  return run(BIN.osascript, [...script.flatMap((l) => ['-e', l]), command], { timeout: 60000 });
}

function registerIpc(ctx) {
  const { getSession, getWindow } = ctx;
  const handle = (channel, fn) => ipcMain.handle(channel, async (e, ...args) => {
    if (!e.senderFrame || e.senderFrame.url.split(/[?#]/)[0] !== PAGE) throw new Error('blocked');
    return fn(...args);
  });
  const guarded = (fn) => async (...args) => {
    try { return await fn(...args); } catch (e) { return { ok: false, msg: e.message }; }
  };
  const ask = async (options) => (await dialog.showMessageBox(getWindow(), options)).response;

  handle('app:info', () => ({ version: app.getVersion(), demo: getSession().provider.demo }));
  handle('demo:set', (on) => { ctx.startSession(!!on); return true; });

  handle('registry:get', () => getSession().registry.load());
  handle('registry:open', async () => { shell.showItemInFolder(getSession().registry.ensureFile()); return { ok: true }; });
  handle('registry:upsert', guarded(async (payload) => {
    const { registry, monitor } = getSession();
    const { agent, groupTitle, originalId } = payload || {};
    const reg = registry.upsert({ agent, groupTitle, originalId });
    if (originalId && originalId !== agent.id) monitor.rename(originalId, agent.id);
    monitor.refresh().catch(() => {});
    return { ok: true, reg };
  }));
  handle('registry:delete', guarded(async (id) => {
    const { registry, monitor, history } = getSession();
    const reg = registry.remove(String(id));
    history.forget(String(id));
    monitor.refresh().catch(() => {});
    return { ok: true, reg };
  }));

  handle('status:all', () => { const { monitor } = getSession(); return Object.keys(monitor.statuses).length ? monitor.statuses : monitor.poll(); });
  handle('status:refresh', () => ctx.pollNow());
  handle('system:get', () => getSession().monitor.system);
  handle('series:get', (id) => getSession().history.series(String(id)));
  handle('events:all', () => getSession().history.allEvents());
  handle('discovery:scan', async () => {
    const { registry, provider } = getSession();
    const known = new Set(flatten(registry.load()).map((a) => a.launchLabel).filter(Boolean));
    return provider.scan(known);
  });

  const settingsPublic = () => ({
    ...getSession().settings.public(),
    canAutoLaunch: app.isPackaged && !getSession().provider.demo,
    autoLaunch: app.isPackaged ? app.getLoginItemSettings().openAtLogin : false,
    approvedCommands: getSession().trust.size
  });
  handle('settings:get', settingsPublic);
  handle('settings:set', (patch) => {
    const s = getSession();
    const rejected = s.settings.patch(patch);
    if (patch && 'autoLaunch' in patch && app.isPackaged && !s.provider.demo) app.setLoginItemSettings({ openAtLogin: !!patch.autoLaunch });
    ctx.applySettings(patch || {});
    return { ...settingsPublic(), rejected };
  });
  handle('trust:clear', () => { getSession().trust.clear(); ctx.pollNow().catch(() => {}); return settingsPublic(); });
  handle('telegram:test', () => {
    const { settings, provider } = getSession();
    if (provider.demo) return { ok: false, msg: 'not available in the demo' };
    return telegram.send(settings.get('tgToken'), settings.get('tgChatId'), '✅ <b>Agent Hub</b>: test message. Alerts work.');
  });

  handle('clipboard:write', (text) => { clipboard.writeText(String(text == null ? '' : text)); return true; });
  handle('auth:copy', (id) => {
    const a = getSession().registry.find(String(id));
    if (!a || !a.auth) return false;
    clipboard.writeText(a.auth);
    return true;
  });
  handle('report:save', guarded(async (text) => {
    const { canceled, filePath } = await dialog.showSaveDialog(getWindow(), {
      title: 'Save report',
      defaultPath: path.join(app.getPath('desktop'), `agent-hub-report-${new Date().toISOString().slice(0, 10)}.md`),
      filters: [{ name: 'Markdown', extensions: ['md'] }]
    });
    if (canceled || !filePath) return { ok: false };
    fs.writeFileSync(filePath, String(text == null ? '' : text), 'utf8');
    return { ok: true, name: path.basename(filePath) };
  }));
  handle('window:compact', (on) => ctx.setCompact(!!on));

  handle('action', guarded(async (id, action) => {
    const session = getSession();
    const { registry, provider, monitor, trust } = session;
    const a = registry.find(String(id));
    if (!a) return { ok: false, msg: 'this agent is no longer in the registry' };
    if (provider.demo && ['open-url', 'open-folder', 'run'].includes(action)) {
      return { ok: true, msg: 'Demo: nothing was opened or started' };
    }
    switch (action) {
      case 'start': case 'stop': case 'restart': {
        if (a.type !== 'service') return { ok: false, msg: 'only services can be controlled' };
        const r = await monitor.control(a, action);
        // launchd needs a moment to settle, so look twice
        for (const ms of [900, 2600]) setTimeout(() => { if (getSession() === session) monitor.refresh().catch(() => {}); }, ms);
        return r;
      }
      case 'open-url':
        if (!a.url) return { ok: false, msg: 'no URL' };
        await shell.openExternal(a.url);
        return { ok: true, msg: 'Opened in the browser' };
      case 'open-folder': {
        const dir = expandHome(a.folder || '');
        if (!path.isAbsolute(dir) || !fs.existsSync(dir)) return { ok: false, msg: 'folder not found' };
        // Opening an .app or a file would launch it. Only plain folders are opened.
        if (fs.statSync(dir).isDirectory() && !path.extname(dir)) {
          const err = await shell.openPath(dir);
          if (err) return { ok: false, msg: err };
        } else shell.showItemInFolder(dir);
        return { ok: true, msg: 'Opened in Finder' };
      }
      case 'logs':
        return a.log ? provider.readLog(a) : { ok: false, msg: 'no log file' };
      case 'run': {
        if (!a.run) return { ok: false, msg: 'no command' };
        if (!trust.isApproved(a.id, 'run', a.run)) {
          const n = await ask({
            type: 'warning', message: `Run this command for “${a.name}”?`,
            detail: `${a.run}\n\nIt opens in Terminal and runs with your user rights.`,
            buttons: ['Run Once', 'Always Allow', 'Cancel'], defaultId: 2, cancelId: 2
          });
          if (n === 2) return { ok: false, cancelled: true };
          if (n === 1) trust.approve(a.id, 'run', a.run);
        }
        const r = await runInTerminal(a.run);
        return r.err ? { ok: false, msg: 'Terminal did not open. Check System Settings, Privacy & Security, Automation.' } : { ok: true, msg: 'Started in Terminal' };
      }
      case 'approve-metric': {
        if (!a.metric || a.metric.type !== 'cmd') return { ok: false, msg: 'this metric needs no approval' };
        const n = await ask({
          type: 'warning', message: `Allow the metric command of “${a.name}”?`,
          detail: `${a.metric.cmd}\n\nIt runs in the background on every refresh, with your user rights. If the text changes, Agent Hub asks again.`,
          buttons: ['Allow', 'Cancel'], defaultId: 1, cancelId: 1
        });
        if (n !== 0) return { ok: false, cancelled: true };
        trust.approve(a.id, 'metric', a.metric.cmd);
        monitor.refresh().catch(() => {});
        return { ok: true, msg: 'Metric allowed' };
      }
      default:
        return { ok: false, msg: 'unknown action' };
    }
  }));
}

module.exports = { registerIpc };
