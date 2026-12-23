'use strict';
// Starts the real app window with an empty home folder and an empty data folder.
const fs = require('fs');
const os = require('os');
const path = require('path');
const { _electron } = require('playwright-core');

const ROOT = path.join(__dirname, '..', '..');

const tempDir = () => fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-e2e-'));

async function open(t, { args = [], files = {}, dir = tempDir() } = {}) {
  const data = path.join(dir, 'data');
  fs.mkdirSync(path.join(dir, 'home', 'Library', 'LaunchAgents'), { recursive: true });
  fs.mkdirSync(data, { recursive: true });
  for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(data, name), typeof content === 'string' ? content : JSON.stringify(content));
  const env = { ...process.env, HOME: path.join(dir, 'home'), AGENT_HUB_DATA_DIR: data, AGENT_HUB_BACKGROUND: '1' };
  delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [ROOT, ...args], env });
  let closed = false;
  const quit = async () => {
    if (closed) return;
    closed = true;
    await Promise.race([app.evaluate(({ app: a }) => a.quit()).catch(() => {}), new Promise((ok) => setTimeout(ok, 3000))]);
    await app.close().catch(() => {});
  };
  t.after(quit);
  const page = await app.firstWindow();
  page.setDefaultTimeout(6000);
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text()); });
  await page.waitForSelector('#side-foot .sf-txt');
  const read = (name) => JSON.parse(fs.readFileSync(path.join(data, name), 'utf8'));
  return { app, page, errors, data, dir, read, quit, text: (sel) => page.locator(sel).first().innerText() };
}
const SEEN = { 'settings.json': { introSeen: true, notify: false } };
const registry = (...agents) => ({ groups: [{ title: 'Mine', agents }] });

module.exports = { open, tempDir, SEEN, registry };
