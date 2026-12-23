'use strict';
// Builds dist/Agent Hub.app from the installed Electron. Run with: npm run pack
// With --dmg it also makes the .dmg and .zip files for a release: npm run dist
// The app is signed ad hoc. Notarising needs a paid Apple account and is not done here.
const { execFileSync } = require('child_process');
const fs = require('fs');
const os = require('os');
const path = require('path');
const pkg = require('../package.json');

const ROOT = path.join(__dirname, '..');
const DIST = path.join(ROOT, 'dist');
const NAME = pkg.productName;
const APP = path.join(DIST, `${NAME}.app`);
const BUNDLE_ID = 'io.github.ugenyng.agent-hub';
const CONTENT = ['src', 'assets', 'examples', 'package.json', 'LICENSE', 'THIRD_PARTY_NOTICES.md'];

const run = (bin, ...args) => execFileSync(bin, args, { stdio: ['ignore', 'pipe', 'inherit'] }).toString();

function editPlist(file, change) {
  const data = JSON.parse(run('/usr/bin/plutil', '-convert', 'json', '-o', '-', file));
  change(data);
  const tmp = `${file}.json`;
  fs.writeFileSync(tmp, JSON.stringify(data));
  run('/usr/bin/plutil', '-convert', 'xml1', '-o', file, tmp);
  fs.rmSync(tmp);
}

function renameHelpers(contents) {
  const frameworks = path.join(contents, 'Frameworks');
  for (const suffix of ['', ' (GPU)', ' (Plugin)', ' (Renderer)']) {
    const from = `Electron Helper${suffix}`;
    const to = `${NAME} Helper${suffix}`;
    const dir = path.join(frameworks, `${to}.app`, 'Contents');
    fs.renameSync(path.join(frameworks, `${from}.app`), path.join(frameworks, `${to}.app`));
    fs.renameSync(path.join(dir, 'MacOS', from), path.join(dir, 'MacOS', to));
    editPlist(path.join(dir, 'Info.plist'), (d) => {
      Object.assign(d, { CFBundleExecutable: to, CFBundleName: to, CFBundleDisplayName: to, CFBundleVersion: pkg.version });
      d.CFBundleIdentifier = `${BUNDLE_ID}.helper${suffix.replace(/[ ()]/g, '').replace(/^(.)/, '.$1')}`;
    });
  }
}

async function build() {
  const asar = await import('@electron/asar');
  const { flipFuses, FuseVersion, FuseV1Options: F } = await import('@electron/fuses');
  const electron = path.join(path.dirname(require.resolve('electron/package.json')), 'dist');
  if (!fs.existsSync(path.join(electron, 'Electron.app'))) throw new Error('Electron is not downloaded yet. Run: npx install-electron --no');

  fs.rmSync(APP, { recursive: true, force: true });
  fs.mkdirSync(DIST, { recursive: true });
  run('/usr/bin/ditto', path.join(electron, 'Electron.app'), APP); // keeps the symlinks inside the frameworks
  const contents = path.join(APP, 'Contents');
  const resources = path.join(contents, 'Resources');
  fs.renameSync(path.join(contents, 'MacOS', 'Electron'), path.join(contents, 'MacOS', NAME));
  renameHelpers(contents);

  fs.rmSync(path.join(resources, 'default_app.asar'));
  fs.rmSync(path.join(resources, 'electron.icns'));
  fs.copyFileSync(path.join(ROOT, 'assets', 'icon.icns'), path.join(resources, 'icon.icns'));
  fs.copyFileSync(path.join(electron, 'LICENSE'), path.join(resources, 'LICENSE.electron.txt'));
  fs.copyFileSync(path.join(electron, 'LICENSES.chromium.html'), path.join(resources, 'LICENSES.chromium.html'));

  // Only the listed files go in. Nothing from the project folder is packed by accident.
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-pack-'));
  for (const item of CONTENT) fs.cpSync(path.join(ROOT, item), path.join(stage, item), { recursive: true, filter: (f) => path.basename(f) !== '.DS_Store' });
  const archive = path.join(resources, 'app.asar');
  await asar.createPackage(stage, archive);
  fs.rmSync(stage, { recursive: true, force: true });
  const hash = require('crypto').createHash('sha256').update(asar.getRawHeader(archive).headerString).digest('hex');

  editPlist(path.join(contents, 'Info.plist'), (d) => {
    for (const key of Object.keys(d)) if (/^NS(AudioCapture|Bluetooth|Camera|Microphone).*UsageDescription$/.test(key)) delete d[key];
    delete d.NSAppTransportSecurity;
    Object.assign(d, {
      CFBundleDisplayName: NAME, CFBundleName: NAME, CFBundleExecutable: NAME, CFBundleIdentifier: BUNDLE_ID,
      CFBundleShortVersionString: pkg.version, CFBundleVersion: pkg.version, CFBundleIconFile: 'icon.icns',
      NSHumanReadableCopyright: '© 2026 Yevhenii Zubov. MIT License.',
      NSAppleEventsUsageDescription: 'Agent Hub opens Terminal to run the commands you allow.',
      ElectronAsarIntegrity: { 'Resources/app.asar': { algorithm: 'SHA256', hash } }
    });
  });

  // Close the ways to run other code inside the signed app.
  await flipFuses(APP, {
    version: FuseVersion.V1,
    [F.RunAsNode]: false,
    [F.EnableNodeOptionsEnvironmentVariable]: false,
    [F.EnableNodeCliInspectArguments]: false,
    [F.EnableEmbeddedAsarIntegrityValidation]: true,
    [F.OnlyLoadAppFromAsar]: true
  });
  run('/usr/bin/xattr', '-cr', APP);
  run('/usr/bin/codesign', '--force', '--deep', '--sign', '-', APP);
  run('/usr/bin/codesign', '--verify', '--deep', '--strict', APP);
  console.log(`Built ${path.relative(ROOT, APP)}`);
}

function makeInstallers() {
  const base = path.join(DIST, `Agent-Hub-${pkg.version}-${process.arch}`);
  for (const ext of ['.zip', '.dmg']) fs.rmSync(base + ext, { force: true });
  run('/usr/bin/ditto', '-c', '-k', '--keepParent', APP, `${base}.zip`);
  const stage = fs.mkdtempSync(path.join(os.tmpdir(), 'agent-hub-dmg-'));
  run('/usr/bin/ditto', APP, path.join(stage, `${NAME}.app`));
  fs.symlinkSync('/Applications', path.join(stage, 'Applications'));
  run('/usr/bin/hdiutil', 'create', '-quiet', '-volname', NAME, '-srcfolder', stage, '-ov', '-format', 'UDZO', `${base}.dmg`);
  fs.rmSync(stage, { recursive: true, force: true });
  console.log(`Built ${path.relative(ROOT, base)}.dmg and .zip`);
}

(async () => {
  if (process.platform !== 'darwin') throw new Error('Agent Hub runs on macOS only');
  await build();
  if (process.argv.includes('--dmg')) makeInstallers();
})().catch((e) => { console.error(e.message); process.exit(1); });
