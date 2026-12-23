'use strict';
const { contextBridge, ipcRenderer } = require('electron');

const call = (channel) => (...args) => ipcRenderer.invoke(channel, ...args);
const on = (channel) => (cb) => { ipcRenderer.on(channel, (_e, ...args) => cb(...args)); };

contextBridge.exposeInMainWorld('hub', {
  appInfo: call('app:info'),
  setDemo: call('demo:set'),
  getRegistry: call('registry:get'),
  openRegistry: call('registry:open'),
  upsertAgent: call('registry:upsert'),
  deleteAgent: call('registry:delete'),
  statusAll: call('status:all'),
  refreshNow: call('status:refresh'),
  action: call('action'),
  discoveryScan: call('discovery:scan'),
  eventsAll: call('events:all'),
  systemGet: call('system:get'),
  seriesGet: call('series:get'),
  settingsGet: call('settings:get'),
  settingsSet: call('settings:set'),
  clearApprovals: call('trust:clear'),
  telegramTest: call('telegram:test'),
  copy: call('clipboard:write'),
  copyAuth: call('auth:copy'),
  reportSave: call('report:save'),
  setCompact: call('window:compact'),
  onStatusPush: on('status:push'),
  onEventsPush: on('events:push'),
  onSystemPush: on('system:push'),
  onMenuAction: on('menu:action'),
  onJumpAgent: on('jump:agent')
});
