import { describe, expect, it } from 'vitest';
import { type BaseEntry, type Stat, conflictName, isSyncIgnored, planSync } from '../src/core/sync/plan.js';

const f = (size: number, mtime: number): Stat => ({ dir: false, size, mtime });
const d: Stat = { dir: true, size: 0, mtime: 1 };
const b = (size: number, local: number, remote: number): BaseEntry => ({ dir: false, size, local, remote });
const bd: BaseEntry = { dir: true, size: 0, local: 0, remote: 0 };
const plan = (base: [string, BaseEntry][], local: [string, Stat][], remote: [string, Stat][]) =>
  planSync(new Map(base), new Map(local), new Map(remote)).map((s) => `${s.kind} ${s.path}`);

describe('planSync (BLG-1313)', () => {
  it('sends a new file either way, and keeps a file both have alike', () => {
    expect(plan([], [['a.txt', f(3, 10)]], [])).toEqual(['push a.txt']);
    expect(plan([], [], [['a.txt', f(3, 10)]])).toEqual(['pull a.txt']);
    expect(plan([], [['a.txt', f(3, 10)]], [['a.txt', f(3, 99)]])).toEqual(['same a.txt']);
  });

  it('carries a change from the side that changed', () => {
    expect(plan([['a', b(3, 10, 20)]], [['a', f(4, 11)]], [['a', f(3, 20)]])).toEqual(['push a']);
    expect(plan([['a', b(3, 10, 20)]], [['a', f(3, 10)]], [['a', f(5, 21)]])).toEqual(['pull a']);
    expect(plan([['a', b(3, 10, 20)]], [['a', f(3, 10)]], [['a', f(3, 20)]])).toEqual(['same a']);
  });

  it('tells a delete from a new file by the base', () => {
    expect(plan([['a', b(3, 10, 20)]], [], [['a', f(3, 20)]])).toEqual(['delete_remote a']);
    expect(plan([['a', b(3, 10, 20)]], [['a', f(3, 10)]], [])).toEqual(['delete_local a']);
    expect(plan([['a', b(3, 10, 20)]], [], [])).toEqual(['forget a']);
  });

  it('keeps a file changed on one side and deleted on the other', () => {
    expect(plan([['a', b(3, 10, 20)]], [['a', f(9, 12)]], [])).toEqual(['push a']);
    expect(plan([['a', b(3, 10, 20)]], [], [['a', f(9, 25)]])).toEqual(['pull a']);
  });

  it('keeps both copies when both sides changed a file', () => {
    expect(plan([['a', b(3, 10, 20)]], [['a', f(4, 11)]], [['a', f(5, 21)]])).toEqual(['conflict a']);
    expect(plan([], [['a', f(4, 11)]], [['a', f(5, 21)]])).toEqual(['conflict a']);
  });

  it('makes folders first, parents before children, and removes deepest first', () => {
    expect(plan([], [['x', d], ['x/y', d], ['x/y/z.txt', f(1, 1)]], [])).toEqual(['mkdir_remote x', 'mkdir_remote x/y', 'push x/y/z.txt']);
    expect(plan([], [], [['x', d], ['x/a', f(1, 1)]])).toEqual(['mkdir_local x', 'pull x/a']);
  });

  it('removes a deleted folder as a whole', () => {
    expect(plan([['x', bd], ['x/a', b(1, 1, 2)], ['x/b', b(1, 1, 2)]], [], [['x', d], ['x/a', f(1, 2)], ['x/b', f(1, 2)]])).toEqual(['delete_remote x']);
  });

  it('keeps a folder deleted on one side when something new went in on the other', () => {
    const steps = plan([['x', bd], ['x/a', b(1, 1, 2)]], [], [['x', d], ['x/a', f(1, 2)], ['x/new', f(5, 9)]]);
    expect(steps).toEqual(['mkdir_local x', 'pull x/new', 'delete_remote x/a']);
  });

  it('names a conflict copy after who made it, beside the original', () => {
    expect(conflictName('docs/notes.md', 'Kayra', new Date(2026, 11, 14, 15, 40))).toBe("docs/notes (Kayra's conflict 2026-12-14 15.40).md");
    expect(conflictName('README', 'A/B', new Date(2026, 0, 2, 3, 4))).toBe("README (AB's conflict 2026-01-02 03.04)");
  });

  it('leaves Finder’s files and pieces in flight alone', () => {
    expect(isSyncIgnored('.DS_Store')).toBe(true);
    expect(isSyncIgnored('report.pdf.beluga-part')).toBe(true);
    expect(isSyncIgnored('report.pdf.beluga-part-abc123')).toBe(true);
    expect(isSyncIgnored('~$doc.docx')).toBe(true);
    expect(isSyncIgnored('report.pdf')).toBe(false);
  });
});
