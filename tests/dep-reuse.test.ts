import { execFile, execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, readlinkSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { afterEach, describe, expect, it } from 'vitest';
import { canClone } from '../src/workspaces/clone-tree.js';
import { type Copier, reuseDependencies, scrubCopiedDeps, undoReuse } from '../src/workspaces/dep-reuse.js';
import { findMentions, mentions, replacePath, replacePaths } from '../src/workspaces/path-mentions.js';
import { installedAsLocked, setupAfterReuse } from '../src/workspaces/setup-clone.js';

/**
 * BLG-1065: a new worktree reuses what another checkout installed (node_modules, Python venvs)
 * when it fits for certain, and leaves the rest to setup. Offline: no registry, no pip downloads.
 */

const dirs: string[] = [];
const tmp = (name = 'reuse-'): string => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), name)));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const write = (file: string, text: string | Buffer): void => {
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, text);
};
/** A plain copy that keeps links as written and times: the logic, on any disk and OS (clones are their own test below). */
const copy: Copier = async (from, to, entries) => {
  for (const e of entries) {
    mkdirSync(path.dirname(path.join(to, e)), { recursive: true });
    cpSync(path.join(from, e), path.join(to, e), { recursive: true, verbatimSymlinks: true, preserveTimestamps: true });
  }
  return { ok: true };
};
const opts = { clones: async () => true, copy };
const nm = (dir: string): string[] => (existsSync(dir) ? readdirSync(dir).sort() : []);

const LOCK = JSON.stringify({ name: 'app', lockfileVersion: 3, packages: { '': { name: 'app' }, 'node_modules/left-pad': { version: '1.3.0' }, 'node_modules/@esbuild/linux-x64': { version: '0.20.0', optional: true } } });
const INSTALLED = JSON.stringify({ packages: { 'node_modules/left-pad': { version: '1.3.0' } } });

/** An npm package at `dir/rel`: its lockfile and, when installed, node_modules with npm's record of it. */
function npmPkg(dir: string, rel = '', o: { lock?: string; installed?: string | false; scripts?: Record<string, string> } = {}): void {
  const at = path.join(dir, rel);
  write(path.join(at, 'package.json'), JSON.stringify({ name: 'app', scripts: o.scripts ?? {} }));
  write(path.join(at, 'package-lock.json'), o.lock ?? LOCK);
  if (o.installed === false) return;
  write(path.join(at, 'node_modules', 'left-pad', 'index.js'), 'module.exports = 1;\n');
  write(path.join(at, 'node_modules', '.vite', 'deps', 'x.js'), `// built in ${dir}\n`);
  write(path.join(at, 'node_modules', '.package-lock.json'), o.installed ?? INSTALLED);
}

describe('path mentions', () => {
  it('counts a path only as a whole', () => {
    const b = (s: string) => Buffer.from(s);
    expect(mentions(b('#!/code/app/.venv/bin/python'), b('/code/app'))).toBe(true);
    expect(mentions(b('home = /code/app'), b('/code/app'))).toBe(true);
    expect(mentions(b('"/code/app"'), b('/code/app'))).toBe(true);
    expect(mentions(b('/code/app2/x and /code/app-old/y and /code/app.bak'), b('/code/app'))).toBe(false);
    expect(replacePath('/code/app/x /code/app2 "/code/app"', '/code/app', '/w/t')).toBe('/w/t/x /code/app2 "/w/t"');
    // Never the tail of a longer path: /tmp/x is not in /private/tmp/x.
    expect(mentions(b('#!/private/code/app/bin'), b('/code/app'))).toBe(false);
    expect(mentions(b('file:///code/app/x'), b('/code/app'))).toBe(true);
  });

  it('rewrites a path written two ways (a symlinked /tmp and its /private/tmp) in one pass, each whole', () => {
    const pairs: Array<[string, string]> = [
      ['/tmp/x', '/w/t'],
      ['/private/tmp/x', '/w/t'],
    ];
    expect(replacePaths('#!/private/tmp/x/.venv/bin/python\nhome /tmp/x/src and /tmp/xy', pairs)).toBe('#!/w/t/.venv/bin/python\nhome /w/t/src and /tmp/xy');
  });

  it('finds a path in big files, split across what is read at once, and links pointing in', async () => {
    const d = tmp();
    const root = '/Users/someone/Projects/game';
    // The path straddles the first megabyte.
    const big = Buffer.alloc(1024 * 1024 + 64, 0x61);
    // After a space (a whole path), straddling the end of the first megabyte.
    Buffer.from(` ${root}/x`).copy(big, 1024 * 1024 - 11);
    write(path.join(d, 'a', 'big.bin'), big);
    write(path.join(d, 'a', 'end.txt'), `ends with ${root}`);
    write(path.join(d, 'a', 'other.txt'), `${root}2/x and ${root}-old`);
    symlinkSync(`${root}/lib`, path.join(d, 'a', 'abs-link'));
    symlinkSync('../a/end.txt', path.join(d, 'rel-link'));
    const found = await findMentions(d, [root]);
    expect(found.files).toEqual(['a/big.bin', 'a/end.txt']);
    // Windows writes the target its own way (D:\Users\…\lib): it still points into the root.
    expect(found.links).toEqual([{ rel: 'a/abs-link', target: readlinkSync(path.join(d, 'a', 'abs-link')) }]);
    expect(path.resolve(found.links[0]!.target)).toBe(path.resolve(`${root}/lib`));
  });
});

describe('node_modules reused from a checkout with the same lockfile', () => {
  it('npm: reused where it installed exactly its lockfile; npm ci runs its install scripts instead', async () => {
    const [main, ws] = [tmp(), tmp()];
    npmPkg(main, '', { scripts: { postinstall: 'node gen.js' } });
    npmPkg(main, 'packages/mac', { lock: LOCK.replace('1.3.0', '9.9.9'), installed: JSON.stringify({ packages: { 'node_modules/left-pad': { version: '9.9.9' } } }) });
    npmPkg(ws, '', { installed: false, scripts: { postinstall: 'node gen.js' } });
    npmPkg(ws, 'packages/mac', { installed: false });
    const result = await reuseDependencies(ws, [main], opts);
    expect(result.reused).toMatchObject([{ kind: 'node', at: '', folders: ['node_modules'], because: 'package-lock.json', manager: 'npm', from: main }]);
    expect(nm(path.join(ws, 'node_modules'))).toEqual(['.package-lock.json', 'left-pad']);
    // Caches are dropped; the sub-package's lockfile differs, so it installs as before.
    expect(existsSync(path.join(ws, 'packages/mac/node_modules'))).toBe(false);
    expect(installedAsLocked(ws)).toBe(true);
    expect(setupAfterReuse('npm ci && npm ci --prefix packages/mac && make gen', ws, result.reused)).toBe('npm run postinstall && npm ci --prefix packages/mac && make gen');
    expect(setupAfterReuse('pnpm install', ws, result.reused)).toBeUndefined();
  });

  it('npm: not from a checkout that hasn’t finished installing, nor over what the worktree has', async () => {
    const [main, half, ws] = [tmp(), tmp(), tmp()];
    npmPkg(half, '', { installed: JSON.stringify({ packages: {} }) });
    npmPkg(ws, '', { installed: false });
    expect((await reuseDependencies(ws, [half], opts)).reused).toEqual([]);
    npmPkg(main);
    write(path.join(ws, 'node_modules', 'mine.txt'), 'mine');
    expect((await reuseDependencies(ws, [main], opts)).reused).toEqual([]);
    expect(nm(path.join(ws, 'node_modules'))).toEqual(['mine.txt']);
  });

  it('pnpm, yarn and bun: reused where they finished installing, and their own install checks it', async () => {
    for (const [file, mark] of [
      ['pnpm-lock.yaml', '.modules.yaml'],
      ['yarn.lock', '.yarn-integrity'],
      ['bun.lock', 'left-pad'],
    ] as const) {
      const [main, ws] = [tmp(), tmp()];
      for (const d of [main, ws]) {
        write(path.join(d, 'package.json'), '{"name":"app"}');
        write(path.join(d, file), 'locked: 1\n');
      }
      write(path.join(main, 'node_modules', mark, 'x'), '1');
      const result = await reuseDependencies(ws, [main], opts);
      expect(result.reused.map((r) => [r.manager, r.because])).toEqual([[file.split('-')[0]!.replace('.lock', ''), file]]);
      // Its own install runs as it is: it finds node_modules up to date.
      expect(setupAfterReuse('pnpm install && yarn && bun install', ws, result.reused)).toBeUndefined();
    }
  });

  it('pnpm: not without its record of a finished install, nor when the lockfiles differ by a byte', async () => {
    const [main, ws] = [tmp(), tmp()];
    write(path.join(main, 'pnpm-lock.yaml'), 'a: 1\n');
    write(path.join(ws, 'pnpm-lock.yaml'), 'a: 1\n');
    write(path.join(main, 'node_modules', 'left-pad', 'index.js'), '1');
    expect((await reuseDependencies(ws, [main], opts)).reused).toEqual([]);
    write(path.join(main, 'node_modules', '.modules.yaml'), 'x');
    write(path.join(ws, 'pnpm-lock.yaml'), 'a: 2\n');
    expect((await reuseDependencies(ws, [main], opts)).reused).toEqual([]);
  });

  it('brings a workspace’s members’ node_modules too, but not another package with its own lockfile', async () => {
    const [main, ws] = [tmp(), tmp()];
    npmPkg(main);
    write(path.join(main, 'packages', 'ui', 'node_modules', 'react', 'index.js'), '1');
    for (const d of [main, ws]) write(path.join(d, 'packages', 'ui', 'package.json'), '{"name":"ui"}');
    npmPkg(ws, '', { installed: false });
    const result = await reuseDependencies(ws, [main], opts);
    expect(result.reused[0]?.folders).toEqual(['node_modules', 'packages/ui/node_modules']);
    expect(existsSync(path.join(ws, 'packages', 'ui', 'node_modules', 'react', 'index.js'))).toBe(true);
  });

  it('takes nothing that names the other checkout: a file in it, or a link into it', async () => {
    const [main, ws] = [tmp(), tmp()];
    npmPkg(main);
    write(path.join(main, 'node_modules', 'native', 'build', 'config.gypi'), `{ "module_root_dir": "${main}/node_modules/native" }`);
    npmPkg(ws, '', { installed: false });
    const named = await reuseDependencies(ws, [main], opts);
    expect(named.reused).toEqual([]);
    expect(named.passed).toEqual(['node_modules not reused: node_modules/native/build/config.gypi names another checkout of the project, so setup installs it']);
    expect(existsSync(path.join(ws, 'node_modules'))).toBe(false);

    rmSync(path.join(main, 'node_modules', 'native'), { recursive: true });
    symlinkSync(path.join(main, 'lib'), path.join(main, 'node_modules', 'lib'));
    expect((await reuseDependencies(ws, [main], opts)).reused).toEqual([]);
    expect(existsSync(path.join(ws, 'node_modules'))).toBe(false);
    // A relative link inside it is fine.
    rmSync(path.join(main, 'node_modules', 'lib'));
    symlinkSync('../left-pad', path.join(main, 'node_modules', 'pad'));
    expect((await reuseDependencies(ws, [main], opts)).reused).toHaveLength(1);
    expect(readlinkSync(path.join(ws, 'node_modules', 'pad'))).toBe(readlinkSync(path.join(main, 'node_modules', 'pad')));
  });

  it('takes nothing that names any other checkout of the project, not only the one it came from', async () => {
    const [main, other, ws] = [tmp(), tmp(), tmp()];
    npmPkg(other);
    write(path.join(other, 'node_modules', 'left-pad', 'paths.json'), JSON.stringify({ root: `${main}/node_modules` }));
    npmPkg(ws, '', { installed: false });
    expect((await reuseDependencies(ws, [other], opts)).reused).toHaveLength(1);
    rmSync(path.join(ws, 'node_modules'), { recursive: true });
    const result = await reuseDependencies(ws, [other], { ...opts, checkouts: [main] });
    expect(result.reused).toEqual([]);
    expect(result.passed[0]).toContain('node_modules/left-pad/paths.json names another checkout of the project');
  });

  it('drops a package’s own app builds that name another checkout (a fresh install has none), and reuses the rest', async () => {
    const [main, ws] = [tmp(), tmp()];
    npmPkg(main);
    const cxx = path.join(main, 'node_modules', '@scope', 'native-kit', 'android', '.cxx', 'release', 'compile_commands.json');
    write(cxx, JSON.stringify([{ directory: `${main}/node_modules/@scope/native-kit/android` }]));
    write(path.join(main, 'node_modules', '@scope', 'native-kit', 'ios', 'build', 'x.log'), `built in ${main}`);
    write(path.join(main, 'node_modules', '@scope', 'native-kit', 'index.js'), 'module.exports = 2;\n');
    npmPkg(ws, '', { installed: false });
    const result = await reuseDependencies(ws, [main], opts);
    expect(result.reused).toHaveLength(1);
    const kit = path.join(ws, 'node_modules', '@scope', 'native-kit');
    expect(existsSync(path.join(kit, 'index.js'))).toBe(true);
    expect(existsSync(path.join(kit, 'android', '.cxx'))).toBe(false);
    expect(existsSync(path.join(kit, 'ios', 'build'))).toBe(false);
    // The main folder keeps its own.
    expect(existsSync(cxx)).toBe(true);
  });

  it('takes the first checkout that fits (the main folder first), and undoes it all on request', async () => {
    const [main, other, ws] = [tmp(), tmp(), tmp()];
    npmPkg(main, '', { installed: false });
    npmPkg(other);
    npmPkg(ws, '', { installed: false });
    const result = await reuseDependencies(ws, [main, other], opts);
    expect(result.reused[0]?.from).toBe(other);
    await undoReuse(ws, result.reused);
    expect(existsSync(path.join(ws, 'node_modules'))).toBe(false);
  });

  it('takes out of a copy’s own node_modules anything that names another checkout, and keeps the rest', async () => {
    const [main, ws] = [tmp(), tmp()];
    npmPkg(ws);
    write(path.join(ws, 'packages', 'ui', 'package-lock.json'), LOCK);
    write(path.join(ws, 'packages', 'ui', 'node_modules', 'x', 'link.json'), JSON.stringify({ to: `${main}/packages/ui` }));
    expect(await scrubCopiedDeps(ws, [main, ws])).toEqual(['packages/ui/node_modules']);
    expect(existsSync(path.join(ws, 'packages', 'ui', 'node_modules'))).toBe(false);
    expect(existsSync(path.join(ws, 'node_modules', 'left-pad', 'index.js'))).toBe(true);
    // Its caches went with the check.
    expect(existsSync(path.join(ws, 'node_modules', '.vite'))).toBe(false);
  });

  it('copies nothing where the disk can’t clone', async () => {
    const [main, ws] = [tmp(), tmp()];
    npmPkg(main);
    npmPkg(ws, '', { installed: false });
    expect(await reuseDependencies(ws, [main], { ...opts, clones: async () => false })).toEqual({ reused: [], passed: [] });
  });

});

const python = ((): string | undefined => {
  try {
    execFileSync('python3', ['-c', 'import venv'], { stdio: 'pipe' });
    return 'python3';
  } catch {
    return undefined;
  }
})();
const run = (file: string, args: string[], cwd: string): Promise<string> =>
  new Promise((resolve, reject) => execFile(file, args, { cwd, env: { ...process.env, VIRTUAL_ENV: '' } }, (err, out) => (err ? reject(err) : resolve(String(out)))));

/** A project with a venv like pip makes it: an editable install of itself, a console script, compiled caches. */
function pyProject(dir: string, requirements = 'six==1.16.0\n'): void {
  write(path.join(dir, 'requirements.txt'), requirements);
  write(path.join(dir, 'src', 'app', '__init__.py'), 'def hello():\n    print("hi")\n');
  execFileSync(python!, ['-m', 'venv', '--without-pip', path.join(dir, '.venv')], { stdio: 'pipe' });
  const site = execFileSync(path.join(dir, '.venv', 'bin', 'python'), ['-c', 'import sysconfig; print(sysconfig.get_paths()["purelib"])'], { encoding: 'utf8' }).trim();
  write(path.join(site, '__editable__.app-0.1.pth'), `${dir}/src\n`);
  write(path.join(site, 'app-0.1.dist-info', 'direct_url.json'), JSON.stringify({ url: pathToFileURL(dir).href, dir_info: { editable: true } }));
  write(path.join(dir, '.venv', 'bin', 'app-hello'), `#!${dir}/.venv/bin/python\nfrom app import hello\nhello()\n`);
  execFileSync('chmod', ['+x', path.join(dir, '.venv', 'bin', 'app-hello')]);
  write(path.join(site, 'six', '__pycache__', 'six.cpython.pyc'), Buffer.concat([Buffer.from([0, 1, 2]), Buffer.from(`${dir}/.venv/lib/six.py`)]));
}

// The venv made here is laid out as on a Mac or Linux (bin/python, #! scripts); Windows makes Scripts\*.exe.
describe.skipIf(!python || process.platform === 'win32')('Python venvs reused and moved over', () => {
  it('moves a venv to the new checkout: its scripts, its editable install, nothing naming the old one', async () => {
    const [main, ws] = [tmp('reuse main '), tmp()];
    pyProject(main);
    write(path.join(ws, 'requirements.txt'), 'six==1.16.0\n');
    write(path.join(ws, 'src', 'app', '__init__.py'), 'def hello():\n    print("hi from the worktree")\n');
    const result = await reuseDependencies(ws, [main], opts);
    expect(result.passed).toEqual([]);
    expect(result.reused).toMatchObject([{ kind: 'python', at: '', folders: ['.venv'], because: 'requirements.txt', from: main }]);
    const venv = path.join(ws, '.venv');
    expect((await findMentions(venv, [main])).files).toEqual([]);
    expect(readFileSync(path.join(venv, 'bin', 'app-hello'), 'utf8').split('\n')[0]).toBe(`#!${ws}/.venv/bin/python`);
    expect(readFileSync(path.join(venv, 'bin', 'activate'), 'utf8')).toContain(ws);
    // It runs from its new place, and imports the worktree's code, not the main folder's.
    expect(realpathSync(JSON.parse(await run(path.join(venv, 'bin', 'python'), ['-c', 'import json,sys; print(json.dumps(sys.prefix))'], ws)))).toBe(realpathSync(venv));
    expect((await run(path.join(venv, 'bin', 'app-hello'), [], ws)).trim()).toBe('hi from the worktree');
    // The main folder's venv is as it was.
    expect(readFileSync(path.join(main, '.venv', 'bin', 'app-hello'), 'utf8')).toContain(`#!${main}/.venv/bin/python`);
  });

  it('leaves it to setup when the declared packages differ, the Python it was made with is gone, or a compiled file names the old checkout', async () => {
    const [main, ws] = [tmp(), tmp()];
    pyProject(main);
    write(path.join(ws, 'requirements.txt'), 'six==1.17.0\n');
    expect((await reuseDependencies(ws, [main], opts)).reused).toEqual([]);

    write(path.join(ws, 'requirements.txt'), 'six==1.16.0\n');
    write(path.join(main, '.venv', 'lib', 'native.so'), Buffer.concat([Buffer.from([0x7f, 0x45, 0x4c, 0x46, 0]), Buffer.from(`${main}/.venv/lib`)]));
    const compiled = await reuseDependencies(ws, [main], opts);
    expect(compiled.reused).toEqual([]);
    expect(compiled.passed[0]).toBe('.venv not reused: lib/native.so is a compiled file that names the folder it was installed in, so setup makes it');
    expect(existsSync(path.join(ws, '.venv'))).toBe(false);

    rmSync(path.join(main, '.venv', 'lib', 'native.so'));
    const cfg = path.join(main, '.venv', 'pyvenv.cfg');
    writeFileSync(cfg, readFileSync(cfg, 'utf8').replace(/^home\s*=.*$/m, 'home = /nowhere/python/bin'));
    expect((await reuseDependencies(ws, [main], opts)).reused).toEqual([]);
  });
});

const realClones = await (async () => {
  const d = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'reuse-probe-')));
  const ok = (await canClone(d, path.join(d, 'w'))).ok;
  rmSync(d, { recursive: true, force: true });
  return ok;
})();

describe.skipIf(!realClones)('with real copy-on-write clones', () => {
  it('clones node_modules and a venv from the main folder', async () => {
    const [main, ws] = [tmp(), tmp()];
    npmPkg(main);
    npmPkg(ws, '', { installed: false });
    if (python) {
      pyProject(main);
      write(path.join(ws, 'requirements.txt'), 'six==1.16.0\n');
    }
    const result = await reuseDependencies(ws, [main]);
    expect(result.reused.map((r) => r.kind)).toEqual(python ? ['node', 'python'] : ['node']);
    expect(readFileSync(path.join(ws, 'node_modules', 'left-pad', 'index.js'), 'utf8')).toBe('module.exports = 1;\n');
  });
});
