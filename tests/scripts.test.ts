import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import {
  checkSetup,
  detectRun,
  detectSetup,
  nestedPackages,
  resolveScripts,
  saveProjectFile,
  saveProjectPlanDone,
  scriptEnv,
} from '../src/workspaces/scripts.js';

let dir: string;
const touch = (name: string, content = '') => writeFileSync(path.join(dir, name), content);
const pkg = (scripts: Record<string, unknown>) => touch('package.json', JSON.stringify({ name: 'x', scripts }));

beforeEach(() => {
  dir = mkdtempSync(path.join(os.tmpdir(), 'klaud-scripts-'));
});

describe('detectSetup', () => {
  it.each([
    ['pnpm-lock.yaml', 'pnpm install'],
    ['package-lock.json', 'npm install'],
    ['uv.lock', 'uv sync'],
  ])('%s → %s', (file, command) => {
    touch(file);
    expect(detectSetup(dir)).toBe(command);
  });

  it('creates a venv for requirements.txt', () => {
    touch('requirements.txt');
    expect(detectSetup(dir, 'darwin')).toBe('python3 -m venv .venv && .venv/bin/pip install -r requirements.txt');
    expect(detectSetup(dir, 'win32')).toBe('python -m venv .venv && .venv/Scripts/pip install -r requirements.txt');
  });

  describe('nested packages with their own lockfile', () => {
    const sub = (at: string, files: string[]) => {
      mkdirSync(path.join(dir, at), { recursive: true });
      for (const f of files) touch(path.join(at, f), f === 'package.json' ? '{}' : '');
    };

    it('installs each one after the root (a root npm install leaves them empty)', () => {
      pkg({});
      touch('package-lock.json');
      sub('packages/mac', ['package.json', 'package-lock.json']);
      sub('packages/web', ['package.json', 'pnpm-lock.yaml']);
      sub('packages/shared', ['package.json']); // no lockfile of its own: not installed on its own
      sub('apps/site', ['README.md']);
      expect(detectSetup(dir)).toBe('npm install && (cd packages/mac && npm install) && (cd packages/web && pnpm install)');
      expect(nestedPackages(dir)).toEqual(['packages/mac', 'packages/web']);
    });

    it('leaves them to the root when it has workspaces or installs them itself', () => {
      sub('packages/mac', ['package.json', 'package-lock.json']);
      touch('package.json', JSON.stringify({ workspaces: ['packages/*'] }));
      expect(detectSetup(dir)).toBe('npm install');
      touch('package.json', JSON.stringify({ scripts: { postinstall: 'cd packages/mac && npm ci' } }));
      expect(detectSetup(dir)).toBe('npm install');
      touch('package.json', '{}');
      touch('pnpm-workspace.yaml', 'packages:\n  - packages/*\n');
      expect(detectSetup(dir)).toBe('npm install');
    });
  });
});

describe("the project's own tooling", () => {
  const tmp = (files: Record<string, string>): string => {
    const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-tooling-'));
    for (const [name, content] of Object.entries(files)) writeFileSync(path.join(d, name), content);
    return d;
  };
  it('uses Makefile and justfile targets before guessing from files', () => {
    const dir = tmp({ Makefile: 'VERSION := 1\n.PHONY: deps run\ndeps:\n\tnpm ci\nrun build: deps\n\tnode .\n', 'package-lock.json': '{}', 'package.json': JSON.stringify({ scripts: { dev: 'vite' } }) });
    expect(detectSetup(dir)).toBe('make deps');
    expect(detectRun(dir)).toBe('make run');
    const just = tmp({ justfile: 'set shell := ["bash", "-c"]\n@setup:\n    uv sync\nserve port="8000":\n    uv run app\n' });
    expect(detectSetup(just)).toBe('just setup');
    expect(detectRun(just)).toBe('just serve');
  });

  it("never runs `make install` (it often installs into the system), and falls back to the files", () => {
    const dir = tmp({ Makefile: 'install:\n\tcp app /usr/local/bin\n', 'package-lock.json': '{}', 'package.json': '{}' });
    expect(detectSetup(dir)).toBe('npm install');
    expect(detectRun(dir)).toBeUndefined();
  });
});

describe('detectRun', () => {
  it('falls back to start when there is no dev', () => {
    pkg({ start: 'node .' });
    expect(detectRun(dir)).toBe('npm run start');
  });

  it('ignores invalid package.json', () => {
    touch('package.json', '{not json');
    touch('Cargo.toml');
    expect(detectRun(dir)).toBe('cargo run');
  });
});

describe('resolveScripts', () => {
  it('prefers yours > beluga.json > conductor.json > detected', () => {
    touch('package-lock.json');
    pkg({ dev: 'vite' });
    expect(resolveScripts(dir)).toEqual({ setup: { command: 'npm install', source: 'detected' }, run: { command: 'npm run dev', source: 'detected' } });

    touch('conductor.json', JSON.stringify({ scripts: { setup: 'c-setup', run: 'c-run' } }));
    expect(resolveScripts(dir)).toEqual({ setup: { command: 'c-setup', source: 'conductor.json' }, run: { command: 'c-run', source: 'conductor.json' } });

    touch('beluga.json', JSON.stringify({ scripts: { setup: 'b-setup' } }));
    expect(resolveScripts(dir)).toEqual({ setup: { command: 'b-setup', source: 'beluga.json' }, run: { command: 'c-run', source: 'conductor.json' } });

    expect(resolveScripts(dir, { run: 'mine' })).toEqual({ setup: { command: 'b-setup', source: 'beluga.json' }, run: { command: 'mine', source: 'yours' } });
  });
});

describe('saveProjectFile', () => {
  const read = () => JSON.parse(readFileSync(path.join(dir, 'beluga.json'), 'utf8')) as Record<string, unknown>;

  it('keeps other fields and existing scripts', () => {
    touch('beluga.json', JSON.stringify({ prPrompt: 'p', other: 1, scripts: { setup: 'old', run: 'keep' } }));
    saveProjectFile(dir, { setup: 'new' });
    expect(read()).toEqual({ prPrompt: 'p', other: 1, scripts: { setup: 'new', run: 'keep' } });
  });

  it('never writes over a file that isn’t JSON (the team’s other fields would be lost): it says to fix it first', () => {
    touch('beluga.json', '{nope');
    expect(() => saveProjectFile(dir, { run: 'go' })).toThrow(/beluga.json isn’t valid JSON, so it wasn’t changed/);
    expect(readFileSync(path.join(dir, 'beluga.json'), 'utf8')).toBe('{nope');
  });

  it('keeps writing an old klaud.json while it is the only one there (teammates on klaud still read it)', () => {
    touch('klaud.json', JSON.stringify({ prPrompt: 'p', scripts: { run: 'keep' } }));
    expect(saveProjectFile(dir, { setup: 'new' })).toBe('klaud.json');
    expect(JSON.parse(readFileSync(path.join(dir, 'klaud.json'), 'utf8'))).toEqual({ prPrompt: 'p', scripts: { setup: 'new', run: 'keep' } });
    expect(existsSync(path.join(dir, 'beluga.json'))).toBe(false);
    expect(resolveScripts(dir)).toEqual({ setup: { command: 'new', source: 'klaud.json' }, run: { command: 'keep', source: 'klaud.json' }, prPrompt: 'p' });
    // Once a beluga.json is there, it wins.
    touch('beluga.json', JSON.stringify({ scripts: { run: 'b-run' } }));
    expect(resolveScripts(dir).run).toEqual({ command: 'b-run', source: 'beluga.json' });
  });
});

describe('planDone in beluga.json', () => {
  it('is saved beside the other fields, read back, cleared, and a bad one is dropped (the rest still counts)', () => {
    writeFileSync(path.join(dir, 'beluga.json'), JSON.stringify({ scripts: { setup: 'npm ci' } }));
    saveProjectPlanDone(dir, { do: 'status', status: 'done' });
    expect(resolveScripts(dir)).toMatchObject({ setup: { command: 'npm ci' }, planDone: { do: 'status', status: 'done' } });
    saveProjectPlanDone(dir, undefined);
    expect(JSON.parse(readFileSync(path.join(dir, 'beluga.json'), 'utf8'))).toEqual({ scripts: { setup: 'npm ci' } });
    writeFileSync(path.join(dir, 'beluga.json'), JSON.stringify({ scripts: { setup: 'npm ci' }, planDone: { do: 'agent', prompt: '' } }));
    expect(resolveScripts(dir)).toMatchObject({ setup: { command: 'npm ci' } });
    expect(resolveScripts(dir).planDone).toBeUndefined();
  });
});

describe('scriptEnv', () => {
  it('sets Beluga and conductor variables', () => {
    expect(scriptEnv({ path: '/w', name: 'tokyo', projectRoot: '/p', branch: 'feat/x' })).toEqual({
      BELUGA_WORKSPACE_PATH: '/w',
      BELUGA_WORKSPACE_NAME: 'tokyo',
      BELUGA_ROOT_PATH: '/p',
      BELUGA_BRANCH: 'feat/x',
      // The names from before the rename, for scripts that still read them.
      KLAUD_WORKSPACE_PATH: '/w',
      KLAUD_WORKSPACE_NAME: 'tokyo',
      KLAUD_ROOT_PATH: '/p',
      KLAUD_BRANCH: 'feat/x',
      CONDUCTOR_WORKSPACE_PATH: '/w',
      CONDUCTOR_WORKSPACE_NAME: 'tokyo',
      CONDUCTOR_ROOT_PATH: '/p',
    });
  });
});

describe('checkSetup', () => {
  it('skips a JavaScript install where there is no package.json', () => {
    expect(checkSetup(dir, 'yarn')).toMatchObject({ kind: 'skip' });
    expect(checkSetup(dir, 'npm ci')).toMatchObject({ kind: 'skip' });
  });

  it("swaps in the package manager the project's lockfile belongs to", () => {
    pkg({});
    touch('pnpm-lock.yaml');
    expect(checkSetup(dir, 'yarn install')).toEqual({ kind: 'swap', command: 'pnpm install', reason: 'it uses pnpm (pnpm-lock.yaml), not yarn' });
    expect(checkSetup(dir, 'pnpm install --frozen-lockfile')).toEqual({ kind: 'ok' });
  });

  it('a project learned to need no setup has none, unless you set one', () => {
    touch('yarn.lock');
    expect(resolveScripts(dir, { skipSetup: true }).setup).toBeUndefined();
    expect(resolveScripts(dir, { skipSetup: true, setup: 'make' }).setup).toEqual({ command: 'make', source: 'yours' });
  });
});
