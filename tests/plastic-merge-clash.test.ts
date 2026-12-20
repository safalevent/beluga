import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { KEEP_OVER_DELETE, bringIntoTask, taskBinarySides, taskMergePreview } from '../src/workspaces/plastic-tasks.js';
import { fakeCm } from './fake-cm.js';

const REP = 'Cloud Repositories/game@team@unity';
const dirs: string[] = [];
const tmp = (): string => {
  const d = mkdtempSync(path.join(os.tmpdir(), 'beluga-clash-'));
  dirs.push(d);
  return d;
};
afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

// cm 11's own words for both clashes, from a lab run (B22-95).
const CLASHES = 'Divergent move conflict: \n\tSource: Moved from /dm.txt to /dm-into.txt\n\tDestination: Moved from /dm.txt to /dm-task.txt\nEvil twin conflict: \n\tSource: Added /twin.txt\n\tDestination: Added /twin.txt\n';
const SETTLED = `${CLASHES}\nGoing to resolve the following conflict:\n${CLASHES.split('Evil')[0]}The conflict was resolved with the configured resolution.\n\nGoing to resolve the following conflict:\nEvil${CLASHES.split('Evil')[1]}The conflict was resolved with the configured resolution.\n`;

describe('merge clashes Plastic settles itself (B22-95)', () => {
  it('the preview reads every file both changed: a same-line clash in the 55th of 60 is named', async () => {
    const both = Array.from({ length: 60 }, (_, n) => `The file /f${n}.txt needs to be merged from cs:2 to cs:3 base cs:1. Changed by both contributors.`).join('\n');
    const { cm } = fakeCm((args) => {
      if (args[0] === 'merge') return both;
      if (args[0] !== 'cat') return '';
      const at = /#cs:(\d)@/.exec(args[1]!)![1];
      // f54 (the 55th) changed its one line on both sides; every other file is the same everywhere.
      return args[1]!.includes('/f54.txt') ? (at === '1' ? 'base\n' : `side ${at}\n`) : 'same\n';
    });
    const preview = await taskMergePreview(cm, { dir: '/p/t', branch: '/main/x', base: '/main', baseCs: 1, rep: REP, into: '/main', root: '/p/game', uncommitted: 0 });
    expect(preview.conflicts).toEqual(['f54.txt']);
  });

  it('an evil twin and a divergent move are listed with both sides, and nothing changes', async () => {
    const dir = tmp();
    writeFileSync(path.join(dir, 'twin.txt'), 'from task\n');
    const { cm, calls } = fakeCm((args) => (args[0] === 'merge' ? CLASHES : args[0] === 'ls' ? '10|81\n' : args[0] === 'find' ? '2026-12-20T10:00:00\n' : ''));
    const sides = await taskBinarySides(cm, { dir, rep: REP, from: '/main' });
    expect(sides).toEqual([
      { file: 'dm.txt', kind: 'move', task: { path: 'dm-task.txt' }, branch: { path: 'dm-into.txt' } },
      { file: 'twin.txt', kind: 'twin', task: { size: 10, at: expect.any(Number) }, branch: { size: 10, at: Date.parse('2026-12-20T10:00:00') } },
    ]);
    expect(calls.find((c) => c.args[0] === 'ls')!.args).toContain(`--tree=br:/main@${REP}`);
    expect(calls.some((c) => c.args.includes('--merge') || c.args[0] === 'checkin')).toBe(false);
  });

  it('each pick goes to cm as its resolution, without --nointeractiveresolution; unpicked or mixed is refused first', async () => {
    const run = async (keep: Record<string, 'task' | 'branch'>, files: readonly string[]) => {
      const dir = tmp();
      for (const f of files) writeFileSync(path.join(dir, f), 'x\n');
      const { cm, calls } = fakeCm((args) => (args[0] === 'merge' ? (args.includes('--merge') ? SETTLED : CLASHES) : ''));
      const out = await bringIntoTask(cm, { dir, branch: '/main/beluga-jump', rep: REP, from: '/main' }, keep);
      return { out, merge: calls.find((c) => c.args.includes('--merge'))!.args };
    };
    const task = await run({ 'dm.txt': 'task', 'twin.txt': 'task' }, ['dm-task.txt', 'twin.txt']);
    expect(task.out.conflicts).toEqual([]);
    expect(task.merge).toEqual(['merge', 'br:/main', '--merge', '--keepdestination', `--automaticresolution=${KEEP_OVER_DELETE};eviltwin-dst;divergentmove-dst`]);
    const branch = await run({ 'dm.txt': 'branch', 'twin.txt': 'branch' }, ['dm-into.txt', 'twin.txt']);
    expect(branch.merge).toContain(`--automaticresolution=${KEEP_OVER_DELETE};eviltwin-src;divergentmove-src`);
    // The moved file isn't where the picked side put it: the merge is undone and the file named.
    await expect(run({ 'dm.txt': 'branch', 'twin.txt': 'task' }, ['dm-task.txt'])).rejects.toThrow(/didn’t keep dm-into\.txt/);

    const { cm, calls } = fakeCm((args) => (args[0] === 'merge' ? CLASHES : ''));
    const t = { dir: tmp(), branch: '/main/beluga-jump', rep: REP, from: '/main' };
    await expect(bringIntoTask(cm, t, { 'dm.txt': 'task' })).rejects.toThrow(/twin\.txt .*pick which side to keep/);
    await expect(bringIntoTask(cm, t)).rejects.toThrow(/dm\.txt, twin\.txt .*pick which side to keep/);
    expect(calls.some((c) => c.args.includes('--merge') || c.args[0] === 'checkin')).toBe(false);
  });
});
