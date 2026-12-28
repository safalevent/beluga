import { existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { beforeEach, describe, expect, it } from 'vitest';
import { checkSetup, detectRun, detectSetup, nestedPackages, resolveScripts, saveProjectFile } from '../src/workspaces/scripts.js';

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
  });
});

describe("the project's own tooling", () => {
  const tmp = (files: Record<string, string>): string => {
    const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-tooling-'));
    for (const [name, content] of Object.entries(files)) writeFileSync(path.join(d, name), content);
    return d;
  };

  it("never runs `make install` (it often installs into the system), and falls back to the files", () => {
    const dir = tmp({ Makefile: 'install:\n\tcp app /usr/local/bin\n', 'package-lock.json': '{}', 'package.json': '{}' });
    expect(detectSetup(dir)).toBe('npm install');
    expect(detectRun(dir)).toBeUndefined();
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

describe('checkSetup', () => {
  it("swaps in the package manager the project's lockfile belongs to", () => {
    pkg({});
    touch('pnpm-lock.yaml');
    expect(checkSetup(dir, 'yarn install')).toEqual({ kind: 'swap', command: 'pnpm install', reason: 'it uses pnpm (pnpm-lock.yaml), not yarn' });
    expect(checkSetup(dir, 'pnpm install --frozen-lockfile')).toEqual({ kind: 'ok' });
  });
});
