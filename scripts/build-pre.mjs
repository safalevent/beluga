#!/usr/bin/env node
// Beluga Pre, built on this Mac and published nowhere (BLG-1649, decision pre-local-only):
//   1. Beluga Pre.app (packages/mac/src-tauri/tauri.pre.conf.json: its own bundle id, name and
//      beluga-pre:// links; BELUGA_CHANNEL=pre baked in: ~/.beluga-pre, its own service), put in
//      /Applications beside Beluga.app;
//   2. the Linux server bundle as one file (build-server.mjs --channel pre), with install.sh beside it,
//      and the commands that install it on a factory.
// No GitHub release, no CI job, no updater artifacts.
//
// Usage (packages/mac: npm run build:pre):
//   node scripts/build-pre.mjs [--linux-arch x64|arm64] [--out pre-out] [--no-app] [--no-server] [--no-install] [--host lucebox]
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, rmSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const mac = path.join(root, 'packages/mac');
const has = (name) => process.argv.includes(name);
const flag = (name, fallback) => (has(name) ? process.argv[process.argv.indexOf(name) + 1] : fallback);
const out = path.resolve(flag('--out', path.join(root, 'pre-out')));
const linuxArch = flag('--linux-arch', 'x64');
const host = flag('--host', 'lucebox');
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });
const channelEnv = { ...process.env, BELUGA_CHANNEL: 'pre' };
const APP = 'Beluga Pre.app';

mkdirSync(out, { recursive: true });

if (!has('--no-app')) {
  if (process.platform !== 'darwin') throw new Error('Beluga Pre.app builds on a Mac; on this computer, use --no-app.');
  // The engine and Node inside the app, as app:build makes them (widgets stay out: they need Beluga's own id).
  run(process.execPath, [path.join(root, 'scripts/build-sidecar.mjs')], { cwd: mac });
  run('npx', ['tauri', 'build', '--bundles', 'app', '--config', 'src-tauri/tauri.pre.conf.json'], { cwd: mac, env: channelEnv });
  const built = path.join(mac, 'src-tauri/target/release/bundle/macos', APP);
  if (!existsSync(built)) throw new Error(`The build made no ${APP}`);
  if (has('--no-install')) {
    cpSync(built, path.join(out, APP), { recursive: true, verbatimSymlinks: true });
    console.log(`\n${APP}: ${path.join(out, APP)}`);
  } else {
    // Only Beluga Pre is replaced: Beluga.app stays as it is.
    try {
      execFileSync('osascript', ['-e', 'tell application id "io.github.kayraucklnc.beluga.pre" to quit'], { stdio: 'ignore', timeout: 10_000 });
    } catch {
      // It wasn't running.
    }
    const dest = path.join('/Applications', APP);
    rmSync(dest, { recursive: true, force: true });
    run('ditto', [built, dest]);
    console.log(`\n${APP} is in /Applications, beside Beluga.app. Its home is ~/.beluga-pre; its links are beluga-pre://.`);
  }
}

if (!has('--no-server')) {
  run(process.execPath, [path.join(root, 'scripts/build-server.mjs'), '--os', 'linux', '--arch', linuxArch, '--channel', 'pre', '--out', out]);
  const file = `beluga-server-pre-linux-${linuxArch}.tar.gz`;
  if (!existsSync(path.join(out, file))) throw new Error(`No ${file} was made`);
  console.log(`
The Linux server file: ${path.join(out, file)}
Install it on ${host} (Beluga Pre runs beside Beluga there, as the user beluga):
  scp "${path.join(out, file)}" "${path.join(out, 'install.sh')}" ${host}:
  ssh -t ${host} 'sudo BELUGA_CHANNEL=pre sh install.sh ${file} && sudo beluga-pre factory setup'
`);
}
