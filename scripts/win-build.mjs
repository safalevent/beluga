#!/usr/bin/env node
// Local Windows builds, as fast as they go while the engine, the UI and the Tauri shell are all really built.
//   scripts/rebuild-beluga.bat    → installer: Beluga's own installer, from the main worktree, shown in Explorer
//   scripts/beluga-dev.bat        → dev: this worktree as Beluga Dev, opened beside the Beluga you use
//   scripts/beluga-dev.bat stop   → closes this worktree's Beluga Dev
// Beluga Dev shares nothing with Beluga: see docs/updates.md, "Building on Windows".
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants, copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const here = path.resolve(import.meta.dirname, '..');
const json = (file) => JSON.parse(readFileSync(file, 'utf8'));
const began = Date.now();
const secs = (from) => `${((Date.now() - from) / 1000).toFixed(1)}s`;

/** Run a step with its output shown; rejects when it fails. */
function step(name, cmd, args, opts = {}) {
  const from = Date.now();
  console.log(`> ${name}`);
  return new Promise((resolve, reject) => {
    // npm is npm.cmd on Windows, which only runs through a shell.
    const child = spawn(cmd, args, { stdio: 'inherit', shell: cmd === 'npm', ...opts });
    child.on('error', reject);
    child.on('exit', (code) => {
      if (code !== 0) return reject(new Error(`${name} failed (exit ${code})`));
      console.log(`  ${name}: ${secs(from)}`);
      resolve();
    });
  });
}

/** The first worktree git lists is always the main one. */
const mainWorktree = () => path.resolve(/^worktree (.+)$/m.exec(execFileSync('git', ['worktree', 'list', '--porcelain'], { cwd: here, encoding: 'utf8' }))[1]);

/** npm install, only when node_modules isn't what package-lock.json asks for (npm keeps its own copy of the lock there). */
async function dependencies(dir) {
  const installed = path.join(dir, 'node_modules/.package-lock.json');
  const have = existsSync(installed) ? json(installed).packages : {};
  const want = Object.entries(json(path.join(dir, 'package-lock.json')).packages);
  if (want.every(([at, p]) => !at || p.link || (have[at] ? have[at].version === p.version : p.optional))) return;
  await step(`npm install (${path.relative(path.dirname(dir), dir)})`, 'npm', ['install', '--no-audit', '--no-fund', '--prefer-offline'], { cwd: dir });
}

const tauriBuild = (root, name, args, config, env) => {
  const mac = path.join(root, 'packages/mac');
  return step(name, process.execPath, [path.join(mac, 'node_modules/@tauri-apps/cli/tauri.js'), 'build', ...args, '--config', JSON.stringify(config)], { cwd: mac, env });
};

async function installer() {
  const root = mainWorktree();
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim();
  console.log(`Beluga's installer from ${root}\n  ${git('rev-parse', '--abbrev-ref', 'HEAD')} at ${git('log', '-1', '--format=%h %s')}${git('status', '--porcelain') ? '\n  with changes that are not committed' : ''}\n`);
  await dependencies(root);
  await dependencies(path.join(root, 'packages/mac'));
  await step('engine and UI', process.execPath, [path.join(root, 'scripts/build-sidecar.mjs'), '--reuse'], { cwd: root });
  // The last build's installer goes first, so the one shown is always the one just made.
  const out = path.join(root, 'packages/mac/src-tauri/target/release/bundle/nsis');
  rmSync(out, { recursive: true, force: true });
  // Quicker than a release, same app: the UI is already built, no update signature (it needs the
  // maintainers' key), nothing compressed, and no link-time optimization.
  await tauriBuild(root, 'Tauri and installer', [], { build: { beforeBuildCommand: null }, bundle: { createUpdaterArtifacts: false, windows: { nsis: { compression: 'none' } } } }, {
    ...process.env,
    CARGO_PROFILE_RELEASE_LTO: 'off',
    CARGO_PROFILE_RELEASE_CODEGEN_UNITS: '16',
    CARGO_PROFILE_RELEASE_INCREMENTAL: 'true',
  });
  const made = readdirSync(out).find((f) => f.endsWith('-setup.exe'));
  if (!made) throw new Error(`The build made no installer in ${out}`);
  const file = path.join(out, made);
  console.log(`\n${file} (${secs(began)})`);
  spawn('explorer.exe', [`/select,"${file}"`], { detached: true, stdio: 'ignore', windowsVerbatimArguments: true }).unref();
}

/** Every file's path, size and time under these paths: the same means nothing to build again. */
function inputs(root, paths) {
  const hash = createHash('sha256');
  const add = (rel) => {
    const st = statSync(path.join(root, rel));
    if (!st.isDirectory()) return void hash.update(`${rel}\0${st.size}\0${st.mtimeMs}\n`);
    for (const e of readdirSync(path.join(root, rel)).sort()) add(path.join(rel, e));
  };
  paths.forEach(add);
  return hash.digest('hex');
}

async function dev() {
  const root = here;
  const tauri = path.join(root, 'packages/mac/src-tauri');
  const target = path.join(tauri, 'target');
  const run = path.join(target, 'debug');
  const exe = path.join(run, 'beluga-dev.exe');
  // One identity per worktree, so two agents' builds never meet: its window, single-instance lock, web view data and home.
  const key = `${path.basename(root).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 24)}-${createHash('sha256').update(root.toLowerCase()).digest('hex').slice(0, 6)}`;
  const home = path.join(os.homedir(), '.beluga-dev-builds', key);

  // Only programs that run from this worktree's own build folder. Its engine stops by itself once the app is gone.
  const stop = () =>
    execFileSync(
      'powershell.exe',
      [
        '-NoProfile',
        '-Command',
        `$d = $env:BELUGA_DEV_RUN + '\\'
function Ours { @(Get-CimInstance Win32_Process -Filter "Name='beluga-dev.exe' or Name='node.exe'" | Where-Object { $_.ExecutablePath -and $_.ExecutablePath.StartsWith($d, 'OrdinalIgnoreCase') }) }
Ours | Where-Object Name -eq 'beluga-dev.exe' | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }
for ($i = 0; $i -lt 40 -and (Ours).Count; $i++) { Start-Sleep -Milliseconds 200 }
Ours | ForEach-Object { cmd /c "taskkill /PID $($_.ProcessId) /T /F >nul 2>&1" }
for ($i = 0; $i -lt 15 -and (Ours).Count; $i++) { Start-Sleep -Milliseconds 200 }
if ((Ours).Count) { Write-Host 'Beluga Dev did not close.'; exit 1 }
exit 0`,
      ],
      { stdio: 'inherit', env: { ...process.env, BELUGA_DEV_RUN: run } },
    );
  if (process.argv[3] === 'stop') return stop();

  await dependencies(root);
  await dependencies(path.join(root, 'packages/mac'));
  if (existsSync(exe)) stop();

  const stampFile = path.join(target, 'dev-stamps.json');
  const stamps = existsSync(stampFile) ? json(stampFile) : {};
  const built = async (name, output, paths, cwd) => {
    const now = inputs(root, paths);
    if (stamps[name] === now && existsSync(path.join(root, output))) return console.log(`  ${name}: unchanged`);
    delete stamps[name];
    await step(name, 'npm', ['run', 'build'], { cwd });
    stamps[name] = now;
  };
  const mac = readdirSync(path.join(root, 'packages/mac')).filter((e) => !['node_modules', 'dist', 'src-tauri', 'e2e', 'scripts', 'dmg', 'widgets', 'test-results', 'playwright-report'].includes(e));
  const steps = await Promise.allSettled([
    built('engine', 'dist/cli.js', ['src', 'package.json', 'package-lock.json', 'tsconfig.json', 'tsconfig.build.json'], root),
    built('UI', 'packages/mac/dist/index.html', ['src', ...mac.map((e) => path.join('packages/mac', e))], path.join(root, 'packages/mac')),
  ]);
  mkdirSync(run, { recursive: true });
  writeFileSync(stampFile, JSON.stringify(stamps));
  for (const s of steps) if (s.status === 'rejected') throw s.reason;

  const window = { ...json(path.join(tauri, 'tauri.windows.conf.json')).app.windows[0], title: 'Beluga Dev' };
  const env = {
    ...process.env,
    BELUGA_CHANNEL: 'pre',
    BELUGA_DEV_KEY: key,
    CARGO_PROFILE_DEV_DEBUG: '0',
    // Compiled crates are shared by every worktree; the program itself lands in this one's target.
    // Safe with several worktrees: cargo takes turns, and BELUGA_DEV_KEY makes it compile Beluga's own
    // crate again when another worktree built last (file times alone could take that one's for this one's).
    CARGO_BUILD_BUILD_DIR: path.join(mainWorktree(), 'packages/mac/src-tauri/target/dev-shared'),
    CARGO_TARGET_DIR: target,
  };
  await tauriBuild(
    root,
    'Tauri',
    ['--debug', '--no-bundle'],
    {
      productName: 'Beluga Dev',
      mainBinaryName: 'beluga-dev',
      identifier: `io.github.kayraucklnc.beluga.dev.${key}`,
      build: { beforeBuildCommand: null },
      app: { windows: [window] },
      plugins: { 'deep-link': { desktop: { schemes: ['beluga-dev'] } } },
      // The engine and Node are put beside the program below.
      bundle: { createUpdaterArtifacts: false, resources: null, externalBin: null },
    },
    env,
  );

  // What the installer would unpack beside the program, with this worktree's own node_modules.
  const daemon = path.join(run, 'daemon');
  mkdirSync(daemon, { recursive: true });
  for (const [from, to] of [['dist', 'dist'], ['packages/mac/dist', 'web']]) {
    rmSync(path.join(daemon, to), { recursive: true, force: true });
    cpSync(path.join(root, from), path.join(daemon, to), { recursive: true, filter: (f) => !f.endsWith('.map') });
  }
  const pkg = json(path.join(root, 'package.json'));
  writeFileSync(path.join(daemon, 'package.json'), JSON.stringify({ ...pkg, version: `${pkg.version}+mac.${json(path.join(tauri, 'tauri.conf.json')).version}` }, null, 2));
  if (!existsSync(path.join(daemon, 'node_modules'))) symlinkSync(path.join(root, 'node_modules'), path.join(daemon, 'node_modules'), 'junction');
  const node = path.join(run, 'node.exe');
  if (!existsSync(node) || statSync(node).size !== statSync(process.execPath).size) copyFileSync(process.execPath, node, constants.COPYFILE_FICLONE);

  // Nothing of the Beluga or the Claude that ran this build reaches the app.
  const clean = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(BELUGA|KLAUDE?|CLAUDE|CLAUDECODE)(_|$)/i.test(k)));
  const opened = Date.now();
  const app = spawn(exe, [], { cwd: os.homedir(), env: clean, detached: true, stdio: 'ignore' });
  let ended;
  app.on('exit', (code) => (ended = code));
  app.on('error', (e) => (ended = e.message));
  app.unref();
  const infoFile = path.join(home, 'daemon.json');
  const ready = () => {
    try {
      return statSync(infoFile).mtimeMs >= opened ? json(infoFile) : undefined;
    } catch {
      return undefined; // not written yet, or half written
    }
  };
  let info;
  while (!(info = ready())) {
    if (ended !== undefined) throw new Error(`Beluga Dev closed while starting (${ended}). Its log: ${path.join(home, 'logs/daemon.log')}`);
    if (Date.now() - opened > 45_000) throw new Error(`Beluga Dev's engine didn't start in time. Its log: ${path.join(home, 'logs/daemon.log')}`);
    await new Promise((r) => setTimeout(r, 200));
  }
  console.log(`\nBeluga Dev is open (${secs(began)})\n  program  ${exe} (pid ${app.pid})\n  home     ${home}\n  engine   127.0.0.1:${info.port} (pid ${info.pid})\n  close it with: scripts\\beluga-dev.bat stop`);
}

const modes = { installer, dev };
try {
  if (process.platform !== 'win32') throw new Error('This builds on Windows only.');
  if (!modes[process.argv[2]]) throw new Error('Usage: win-build.mjs installer | dev [stop]');
  await modes[process.argv[2]]();
} catch (e) {
  console.error(`\n${e.message}`);
  process.exitCode = 1;
}
