#!/usr/bin/env node
// TinyASR (github.com/dkaraush/tinyasr) as WebAssembly, from its source at the commit pinned below:
//   tinyasr.wasm           for every computer
//   tinyasr-relaxed.wasm   the same, faster, for a Node with relaxed SIMD (the one the app ships)
// Both are kept in git: they are the same on macOS, Windows and Linux, so nobody needs Rust to build
// Beluga. After a change of COMMIT, run this and commit what it writes.
// Usage: node native/tinyasr/build.mjs [--check] [--out <dir>]
//   --check: build into a temporary folder and compare with the files here (CI does, on Linux)
// Needs git and rustup.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, copyFileSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const REPO = 'https://github.com/dkaraush/tinyasr';
const COMMIT = 'c2e03f26442ab2e4b9e14c3919a85eede2f86d84';
const RUST = '1.99.1';
const TARGET = 'wasm32-unknown-unknown';
const VARIANTS = { 'tinyasr.wasm': '+simd128', 'tinyasr-relaxed.wasm': '+simd128,+relaxed-simd' };

const here = import.meta.dirname;
const check = process.argv.includes('--check');
const run = (cmd, args, opts = {}) => execFileSync(cmd, args, { stdio: 'inherit', ...opts });
const sha256 = (file) => createHash('sha256').update(readFileSync(file)).digest('hex');

const work = mkdtempSync(path.join(os.tmpdir(), 'beluga-tinyasr-'));
const out = check ? path.join(work, 'out') : path.resolve(process.argv.includes('--out') ? process.argv[process.argv.indexOf('--out') + 1] : here);
try {
  mkdirSync(out, { recursive: true });
  // Only the source: the repository also holds every model (1.3 GB).
  const src = path.join(realpathSync(work), 'src');
  mkdirSync(src);
  const git = (...args) => run('git', args, { cwd: src });
  git('init', '-q');
  git('config', 'core.autocrlf', 'false');
  git('remote', 'add', 'origin', REPO);
  git('sparse-checkout', 'set', '--no-cone', '/src/', '/web/wasm/', '/Cargo.toml', '/LICENSE', '/README.md');
  git('fetch', '-q', '--depth', '1', '--filter=blob:none', 'origin', COMMIT);
  git('checkout', '-q', COMMIT);
  // One workspace: Cargo names its crates by their place in it, not by where this folder is (that name
  // ends up in the build, which would then differ from computer to computer).
  appendFileSync(path.join(src, 'Cargo.toml'), '\n[workspace]\nmembers = ["web/wasm"]\n');

  run('rustup', ['toolchain', 'install', RUST, '--profile', 'minimal', '--target', TARGET, '--no-self-update']);
  const sysroot = execFileSync('rustup', ['run', RUST, 'rustc', '--print', 'sysroot'], { encoding: 'utf8' }).trim();
  const cargoHome = process.env.CARGO_HOME ?? path.join(os.homedir(), '.cargo');
  for (const [name, features] of Object.entries(VARIANTS)) {
    // No path of the computer it was built on ends up in the file, so every computer builds the same one.
    const flags = [`-Ctarget-feature=${features}`, `--remap-path-prefix=${src}=tinyasr`, `--remap-path-prefix=${sysroot}=rust`, `--remap-path-prefix=${cargoHome}=cargo`];
    const target = path.join(work, 'target', name);
    run('rustup', ['run', RUST, 'cargo', 'build', '--release', '--target', TARGET, '--target-dir', target], { cwd: path.join(src, 'web', 'wasm'), env: { ...process.env, CARGO_PROFILE_RELEASE_LTO: 'fat', CARGO_ENCODED_RUSTFLAGS: flags.join('\x1f') } });
    copyFileSync(path.join(target, TARGET, 'release', 'tinyasr_web.wasm'), path.join(out, name));
  }
  copyFileSync(path.join(src, 'LICENSE'), path.join(out, 'LICENSE'));
  writeFileSync(path.join(out, 'build.json'), `${JSON.stringify({ repo: REPO, commit: COMMIT, rust: RUST, sha256: Object.fromEntries(Object.keys(VARIANTS).map((n) => [n, sha256(path.join(out, n))])) }, null, 2)}\n`);

  if (check) {
    const differ = Object.keys(VARIANTS).filter((n) => sha256(path.join(out, n)) !== sha256(path.join(here, n)));
    if (differ.length) throw new Error(`${differ.join(' and ')} in native/tinyasr isn’t what its source builds: run node native/tinyasr/build.mjs and commit it`);
    console.log('native/tinyasr is what its source builds');
  }
} finally {
  rmSync(work, { recursive: true, force: true });
}
