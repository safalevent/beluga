import { lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { readTeamEnv, teamPathOk, writeTeamKeys } from '../src/core/team/env-files.js';
import { TEAM_ENV_KEPT, missingFrom, teamKeyOk, teamValueOk, wantsPrint } from '../src/shared/team-env.js';

/**
 * A teamed project's env, key by key (BLG-1071): which keys and files may go to a teammate, what
 * this Mac lacks, and writing a teammate's keys in without touching anything that's there.
 */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-teamenv-'));
  dirs.push(d);
  return d;
};
const put = (root: string, rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};

describe('what may go to a teammate', () => {
  it('keys that make programs run other code never go', () => {
    for (const ok of ['STRIPE_KEY', 'DATABASE_URL', 'NEXT_PUBLIC_URL', 'node_env']) expect(teamKeyOk(ok), ok).toBe(true);
    for (const bad of ['NODE_OPTIONS', 'LD_PRELOAD', 'DYLD_INSERT_LIBRARIES', 'PYTHONSTARTUP', 'BASH_ENV', 'GIT_SSH_COMMAND', 'PATH', 'path', 'EDITOR', '1KEY', 'A-B', 'x'.repeat(200)]) expect(teamKeyOk(bad), bad).toBe(false);
    expect(teamValueOk('sk_live_1')).toBe(true);
    expect(teamValueOk('a\nb')).toBe(false);
    expect(teamValueOk('a\0')).toBe(false);
  });

  it('env files go; .envrc (a shell script), keys and credential folders never do', () => {
    expect(teamPathOk('.env')).toBe(true);
    expect(teamPathOk('apps/web/.env.local')).toBe(true);
    for (const bad of ['.envrc', 'apps/.envrc', '.ssh/.env', '.aws/.env', 'server.pem', '.env.example', '../.env']) expect(teamPathOk(bad), bad).toBe(false);
  });

  it('what this Mac lacks: missing files whole, missing keys in files it has, refused keys left out', () => {
    const mine = new Map([['.env', new Set(['A'])]]);
    const wants = missingFrom(
      [
        { path: '.env', keys: ['A', 'B', 'NODE_OPTIONS'] },
        { path: 'web/.env.local', keys: ['URL'] },
        { path: TEAM_ENV_KEPT, keys: [] },
      ],
      mine,
    );
    expect(wants).toEqual([
      { path: '.env', keys: ['B'] },
      { path: 'web/.env.local', keys: ['URL'] },
    ]);
    expect(missingFrom([{ path: '.env', keys: ['A'] }], mine)).toEqual([]);
    expect(wantsPrint(wants)).toBe('.env:B|web/.env.local:URL');
  });
});

describe('reading and writing a project’s env for the team', () => {
  it('reads keys and values as written, leaving out .envrc, refused keys and values over several lines', async () => {
    const root = tmp();
    put(root, '.env', 'A=1\nexport B="two"\nNODE_OPTIONS=--require ./x\nKEY="-----BEGIN\nabc\n-----END"\n');
    put(root, '.envrc', 'export C=3\n');
    put(root, 'web/.env.local', 'URL=https://x\n');
    const got = await readTeamEnv(root);
    expect([...got.keys()].sort()).toEqual(['.env', 'web/.env.local']);
    expect(Object.fromEntries(got.get('.env')!)).toEqual({ A: '1', B: '"two"' });
  });

  it('a new file is made 0600 with a line saying who it came from', async () => {
    const root = tmp();
    const keys = await writeTeamKeys(root, 'web/.env.local', { URL: 'https://x', TOKEN: '"t"' }, 'Ata', new Date('2026-11-30T10:00:00Z'));
    expect(keys).toEqual(['TOKEN', 'URL']);
    const file = path.join(root, 'web/.env.local');
    expect(readFileSync(file, 'utf8')).toBe('# From Ata through Beluga, 2026-11-30\nTOKEN="t"\nURL=https://x\n');
    // Windows has no POSIX file modes (it reads 0666).
    if (process.platform !== 'win32') expect(statSync(file).mode & 0o777).toBe(0o600);
  });

  it('a file that’s there gets only the keys it lacks, at its end; nothing set changes', async () => {
    const root = tmp();
    put(root, '.env', 'A=mine');
    const keys = await writeTeamKeys(root, '.env', { A: 'theirs', B: '2', NODE_OPTIONS: 'x', C: 'a\nD=evil' }, 'Ata\n# x', new Date('2026-11-30T10:00:00Z'));
    expect(keys).toEqual(['B']);
    expect(readFileSync(path.join(root, '.env'), 'utf8')).toBe('A=mine\n\n# From Ata # x through Beluga, 2026-11-30\nB=2\n');
    expect(await writeTeamKeys(root, '.env', { A: 'theirs' }, 'Ata')).toEqual([]);
  });

  it('never writes through a link, into a folder leading out, or to a refused path', async () => {
    const root = tmp();
    const outside = tmp();
    put(outside, '.env', 'A=1\n');
    symlinkSync(path.join(outside, '.env'), path.join(root, '.env'));
    expect(await writeTeamKeys(root, '.env', { B: '2' }, 'Ata')).toEqual([]);
    expect(readFileSync(path.join(outside, '.env'), 'utf8')).toBe('A=1\n');
    symlinkSync(outside, path.join(root, 'out'));
    expect(await writeTeamKeys(root, 'out/.env.local', { B: '2' }, 'Ata')).toEqual([]);
    expect(lstatSync(path.join(outside)).isDirectory()).toBe(true);
    for (const bad of ['.envrc', '.ssh/.env', '../.env']) expect(await writeTeamKeys(root, bad, { B: '2' }, 'Ata'), bad).toEqual([]);
  });
});
