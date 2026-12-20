import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { GIT_API } from '../src/ipc/git-api.js';
import { GIT_HANDLERS } from '../src/ipc/git-handlers.js';
import type { Session } from '../src/core/session.js';
import { MAX_FILE_DIFF_BYTES } from '../src/workspaces/history.js';
import { changesetBranch, parseLabels, parseMerges, PATH_WHERE_CHARS, plasticCommit, touchedWindow, plasticFilters, plasticLabel, plasticLog } from '../src/workspaces/history-plastic.js';
import { createTask } from '../src/workspaces/plastic-tasks.js';
import { CM_TOO_MUCH, withPatchTool } from '../src/workspaces/plastic.js';
import { fakeCm, verb } from './fake-cm.js';

/** History on a Plastic project: changesets from a fake cm that answers as cm 11 does. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-history-plastic-'));
  dirs.push(d);
  return d;
};

const REP = 'Cloud Repositories/game@team@example.com';
const END = '~~cs-end~~';
const row = (id: number, branch: string, owner: string, comment: string): string => `${id}#2026-12-06T10:52:0${id % 10}#${owner}#${branch}#${id - 1}#${comment}${END}\n`;
const at = { dir: 'w', root: 'w' };
const two = (args: readonly string[]): string => args.slice(0, 2).join(' ');

describe('Plastic history', () => {
  it('lists every branch for the picker, not only the newest 200 (B22-84)', async () => {
    const names = Array.from({ length: 250 }, (_, i) => `/main/task-${i}`);
    const { cm } = fakeCm((args) => (args[0] === 'find' && args[1] === 'branch' ? (/limit (\d+)/.test(args[2]!) ? names.slice(0, Number(/limit (\d+)/.exec(args[2]!)![1])) : names).join('\n') : ''));
    expect((await plasticFilters(cm, 'C:/p/game')).branches).toHaveLength(250);
  });

  it('parses a page with a two-line comment and one with the separator in it', async () => {
    const { cm } = fakeCm((args) => args[1] !== 'changeset' ? '' : row(7, '/main/dev', 'ana@example.com', 'fix: a#b in the HUD') + row(6, '/main/dev', 'ana@example.com', 'dev first line\ndev second line') + row(5, '/main', 'bo@example.com', 'start'));
    const page = await plasticLog(cm, at, { branch: 'all' });
    expect(page.commits.map((c) => [c.hash, c.short, c.subject, c.body, c.parents])).toEqual([
      ['7', 'cs:7', 'fix: a#b in the HUD', undefined, ['6']],
      ['6', 'cs:6', 'dev first line', 'dev second line', ['5']],
      ['5', 'cs:5', 'start', undefined, ['4']],
    ]);
    // Each branch's newest changeset carries its pill.
    expect(page.commits.map((c) => c.refs.map((r) => r.name))).toEqual([['/main/dev'], [], ['/main']]);
    expect(page.commits[0]!.author).toEqual({ name: 'ana@example.com', email: 'ana@example.com' });
  });

  it('asks for the next page at its offset, and "all" has no where', async () => {
    const { cm, calls } = fakeCm((args) => (args[0] === 'status' ? `/main/dev@${REP} (cs:7 - head)\n` : args[1] !== 'changeset' ? '' : row(9, '/main/dev', 'a', 'x') + row(8, '/main/dev', 'a', 'y') + row(7, '/main/dev', 'a', 'z')));
    const first = await plasticLog(cm, at, { branch: 'current', limit: 2 });
    expect(first.next).toBe('2');
    await plasticLog(cm, at, { branch: 'current', limit: 2, before: first.next! });
    await plasticLog(cm, at, { branch: 'all', limit: 2 });
    const queries = calls.filter((c) => verb(c) === 'find changeset').map((c) => c.args[2]);
    expect(queries).toEqual(["where branch='/main/dev' order by changesetid desc limit 3 offset 0", "where branch='/main/dev' order by changesetid desc limit 3 offset 2", 'order by changesetid desc limit 3 offset 0']);
  });

  it('matches the author filter on part of a name, any case', async () => {
    const { cm } = fakeCm((args) => args[1] !== 'changeset' ? '' : row(3, '/main', 'Ana.Lee@example.com', 'a') + row(2, '/main', 'bo@example.com', 'b'));
    const page = await plasticLog(cm, at, { author: 'ANA.l' });
    expect(page.commits.map((c) => c.hash)).toEqual(['3']);
  });

  it('draws a merge as a second parent and a label as a tag, read for the page’s range (B22-98)', async () => {
    const { cm, calls } = fakeCm((args) => {
      if (two(args) === 'find changeset') return row(105, '/main', 'a', 'label me') + row(104, '/main', 'a', 'merge t1') + row(103, '/main', 'a', 'main') + row(102, '/main/t1', 'a', 't1');
      if (two(args) === 'find merge') return '102#104#merge\n90#103#cherrypick\n';
      if (two(args) === 'find label') return '105#fit-lab-1\n105#v1.0\n';
      return '';
    });
    const page = await plasticLog(cm, at, {});
    expect(page.commits.map((c) => [c.hash, c.parents, c.refs.filter((r) => r.kind === 'tag').map((r) => r.name)])).toEqual([
      ['105', ['104'], ['fit-lab-1', 'v1.0']],
      ['104', ['103', '102'], []],
      ['103', ['102'], []],
      ['102', ['101'], []],
    ]);
    expect(calls.find((c) => verb(c) === 'find merge')!.args[2]).toBe('where dstchangeset >= 102 and dstchangeset <= 105');
    expect(calls.find((c) => verb(c) === 'find label')!.args[2]).toBe('where changeset >= 102 and changeset <= 105');
  });

  it('parses merges and labels as cm prints them, and a failed read leaves the line plain', async () => {
    expect([...parseMerges('102->x\r\n102#104#Merge\r\n102#104#merge\r\n7#7#merge\r\n')]).toEqual([['104', ['102']]]);
    expect([...parseLabels('105#fit lab#1\r\n\r\nx#y\r\n')]).toEqual([['105', ['fit lab#1']]]);
    const { cm } = fakeCm((args) => {
      if (two(args) === 'find changeset') return row(5, '/main', 'a', 'x');
      throw new Error('The server is unreachable');
    });
    expect((await plasticLog(cm, at, {})).commits.map((c) => [c.hash, c.parents])).toEqual([['5', ['4']]]);
  });

  it('a path pages through all its changesets, each where short enough for cmd.exe (B22-98)', async () => {
    // Every other changeset: no runs to fold, so the where fills up and the path needs several windows.
    const touched = Array.from({ length: 700 }, (_, i) => 2 * (700 - i));
    const ids = (where: string): number[] => {
      const out: number[] = [];
      for (const m of where.matchAll(/changesetid=(\d+)|\(changesetid<=(\d+) and changesetid>=(\d+)\)/g)) {
        if (m[1]) out.push(Number(m[1]));
        else for (let n = Number(m[2]); n >= Number(m[3]); n--) if (touched.includes(n)) out.push(n);
      }
      return out.sort((a, b) => b - a);
    };
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'history') return touched.join('\n');
      if (two(args) !== 'find changeset') return '';
      const limit = Number(/limit (\d+)/.exec(args[2]!)![1]);
      return ids(args[2]!).slice(0, limit).map((id) => row(id, '/main', 'a', `c${id}`)).join('');
    });
    const seen: string[] = [];
    let before: string | undefined;
    for (let i = 0; i < 20; i++) {
      const page = await plasticLog(cm, at, { path: 'scripts', limit: 300, ...(before ? { before } : {}) });
      seen.push(...page.commits.map((c) => c.hash));
      if (!page.next) break;
      before = page.next;
    }
    expect(seen).toEqual(touched.map(String));
    const wheres = calls.filter((c) => two(c.args) === 'find changeset').map((c) => c.args[2]!);
    expect(wheres.length).toBeGreaterThan(3);
    for (const w of wheres) expect(w.length).toBeLessThan(PATH_WHERE_CHARS + 100);
  });

  it('folds a run of changesets into one range', () => {
    expect(touchedWindow([9, 8, 7, 5, 3, 2]).clause).toBe('((changesetid<=9 and changesetid>=7) or changesetid=5 or (changesetid<=3 and changesetid>=2))');
    expect(touchedWindow(Array.from({ length: 5000 }, (_, i) => 5000 - i))).toEqual({ window: Array.from({ length: 5000 }, (_, i) => 5000 - i), clause: '((changesetid<=5000 and changesetid>=1))' });
  });

  it('labels a changeset with cm label create, with a comment so no editor opens; a bad name is refused before cm', async () => {
    const { cm, calls } = fakeCm(() => '');
    await plasticLabel(cm, 'w', '105', ' fit-lab-2 ');
    expect(calls.map((c) => c.args)).toEqual([['label', 'create', 'lb:fit-lab-2', 'cs:105', '-c=fit-lab-2']]);
    await expect(plasticLabel(cm, 'w', '105', '-c=x')).rejects.toThrow(/letters, digits/);
    await expect(plasticLabel(cm, 'w', '105', 'two words')).rejects.toThrow(/letters, digits/);
    await expect(plasticLabel(cm, 'w', 'cs:105', 'ok')).rejects.toThrow(/no changeset/);
    expect(calls).toHaveLength(1);
  });

  it('joins a changeset’s files with the patch’s counts; a binary is marked and a huge diff truncates', async () => {
    const big = `+${'y'.repeat(MAX_FILE_DIFF_BYTES)}\n`;
    const patch = [
      'diff -rauN --binary a/a.txt b/a.txt\n--- a/a.txt\n+++ b/a.txt\n@@ -1,2 +1,2 @@\n l1\n-l2\n+l3\n+l4\n',
      'diff -rauN --binary a/big.bin b/big.bin\n--- a/big.bin\n+++ b/big.bin\n@@ -1,1 +1,1 @@\n-\u0000\u0001\n+\u0000\u0002\n',
      `diff -rauN --binary a/gen.cs b/gen.cs\n--- a/gen.cs\n+++ b/gen.cs\n@@ -0,0 +1,1 @@\n${big}`,
    ].join('');
    const { cm, calls } = fakeCm((args) => {
      if (two(args) === 'find changeset') return row(8, '/main/dev/t1', 'ana@example.com', 'change a and the art');
      if (args[0] === 'find') return '';
      if (args[0] === 'diff') return 'C|F|"a.txt"|""\r\nC|B|"big.bin"|""\r\nA|F|"gen.cs"|""\r\n';
      return patch;
    });
    const detail = await plasticCommit(cm, 'w', '8');
    expect(detail.files.map((f) => [f.path, f.state, f.added, f.removed, Boolean(f.binary), Boolean(f.diff)])).toEqual([
      ['a.txt', 'modified', 2, 1, false, true],
      ['big.bin', 'modified', 0, 0, true, false],
      ['gen.cs', 'added', 1, 0, false, false],
    ]);
    expect(detail.truncated).toBe(true);
    expect(detail.against).toBe('7');
    // One spec, no path: cm diff never opens its window.
    expect(calls.find((c) => c.args[0] === 'diff')!.args).toEqual(['diff', 'cs:8', '--format={status}|{type}|{path}|{srccmpath}']);
  });

  it('a changeset whose patch is over cm’s cap still lists its files, with no diffs', async () => {
    const { cm } = fakeCm((args) => {
      if (two(args) === 'find changeset') return row(8, '/main/dev/t1', 'ana@example.com', 'a huge texture');
      if (args[0] === 'find') return '';
      if (args[0] === 'diff') return 'C|F|"a.txt"|""\r\nA|B|"Art/huge.psd"|""\r\n';
      throw new Error(CM_TOO_MUCH);
    });
    const detail = await plasticCommit(cm, 'w', '8');
    expect(detail.files.map((f) => [f.path, Boolean(f.diff)])).toEqual([['a.txt', false], ['Art/huge.psd', false]]);
    expect(detail.truncated).toBe(true);
  });

  it('refuses a branch name with a quote before cm runs', async () => {
    const { cm, calls } = fakeCm(() => '');
    await expect(plasticLog(cm, at, { branch: "/main' or '1'='1" })).rejects.toThrow(/no branch called/);
    expect(calls).toEqual([]);
  });

  it('starts a task from a changeset: branch create at it, then the workspace, then the switch', async () => {
    const base = tmp();
    const { cm, calls } = fakeCm((args) => {
      if (args[0] === 'find') return row(6, '/main/dev', 'ana@example.com', 'dev');
      if (args[0] === 'workspace' && args[1] === 'create') mkdirSync(path.join(args[3]!, '.plastic'), { recursive: true });
      return '';
    });
    const branch = await changesetBranch(cm, base, '6');
    await createTask(cm, { root: base, dir: path.join(base, 'task'), name: 'beluga-from-cs6', title: 'from cs6', workspace: 'w1', codeOnly: false, from: { base: branch, baseCs: 6, rep: REP, cs: 6 } });
    expect(calls.map((c) => verb(c))).toEqual(['find changeset', 'branch create', 'workspace create', 'switch br:/main/dev/beluga-from-cs6']);
    expect(calls[1]!.args).toContain('--changeset=cs:6');
  });

  it('leaves a git project’s history to git, and the API takes a changeset number', async () => {
    const { cm, calls } = fakeCm(() => '');
    const manager = { cm, list: [], plasticHistoryAt: () => undefined, historyDir: () => tmp() };
    const s = { workspaces: { manager } } as unknown as Session;
    expect(await GIT_HANDLERS['git.log'](s, 'p', {})).toEqual({ commits: [] });
    expect(calls).toEqual([]);
    const hash = GIT_API['git.commit'].args;
    expect(hash.safeParse(['p', '12']).success).toBe(true);
    expect(hash.safeParse(['p', 'a1b2c3d']).success).toBe(true);
    expect(hash.safeParse(['p', 'cs:12']).success).toBe(false);
  });

  it('gives cm patch a diff tool when it makes a patch and names none', () => {
    const tool = path.join('Git', 'usr', 'bin', 'diff.exe');
    expect(withPatchTool(['patch', 'cs:8'], tool)).toEqual(['patch', 'cs:8', `--tool=${tool}`]);
    expect(withPatchTool(['patch', '--apply', 'x.patch'], tool)).toEqual(['patch', '--apply', 'x.patch']);
    expect(withPatchTool(['patch', 'cs:8', '--tool=d'], tool)).toEqual(['patch', 'cs:8', '--tool=d']);
    expect(withPatchTool(['diff', 'cs:8'], tool)).toEqual(['diff', 'cs:8']);
    expect(withPatchTool(['patch', 'cs:8'], undefined)).toEqual(['patch', 'cs:8']);
  });
});
