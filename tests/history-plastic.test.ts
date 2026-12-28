import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { changesetBranch, parseLabels, parseMerges, PATH_WHERE_CHARS, plasticLog } from '../src/workspaces/history-plastic.js';
import { createTask } from '../src/workspaces/plastic-tasks.js';
import { withPatchTool } from '../src/workspaces/plastic.js';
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

  it('gives cm patch a diff tool when it makes a patch and names none', () => {
    const tool = path.join('Git', 'usr', 'bin', 'diff.exe');
    expect(withPatchTool(['patch', 'cs:8'], tool)).toEqual(['patch', 'cs:8', `--tool=${tool}`]);
    expect(withPatchTool(['patch', '--apply', 'x.patch'], tool)).toEqual(['patch', '--apply', 'x.patch']);
    expect(withPatchTool(['patch', 'cs:8', '--tool=d'], tool)).toEqual(['patch', 'cs:8', '--tool=d']);
    expect(withPatchTool(['diff', 'cs:8'], tool)).toEqual(['diff', 'cs:8']);
    expect(withPatchTool(['patch', 'cs:8'], undefined)).toEqual(['patch', 'cs:8']);
  });
});
