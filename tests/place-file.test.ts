import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, renameSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { finishPlacing, landWaiting, newestOf, placeFile } from '../src/core/place-file.js';
import { clearFolder } from '../src/workspaces/manager.js';
import { deleteFolderInBackground, deletesSettled } from '../src/workspaces/others.js';

/** Saves of one file while another program holds it: never on the thread, never lost, never older over newer. */
describe('a save of a held file', () => {
  let dir: string;
  let file: string;
  let held: boolean;
  let n = 0;
  /** As Windows does it: a held file can't be replaced; anything else can be renamed. */
  const move = (a: string, b: string): void => {
    if (held && b === file) throw Object.assign(new Error('EPERM'), { code: 'EPERM' });
    renameSync(a, b);
  };
  const save = (text: string): void => {
    const tmp = `${file}.${++n}.tmp`;
    writeFileSync(tmp, text);
    placeFile(tmp, file, { platform: 'win32', move });
  };
  const now = (): string => readFileSync(newestOf(file, 'win32'), 'utf8');

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    dir = mkdtempSync(path.join(os.tmpdir(), 'place-file-'));
    file = path.join(dir, 'workspaces.json');
    held = false;
    save('first');
    // Written a while ago, as a file is that a program reads.
    utimesSync(file, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    held = true;
  });
  afterEach(() => {
    held = false;
    finishPlacing(() => undefined);
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  it('does not wait on the thread, and the newest of several saves is the one that lands', () => {
    const from = performance.now();
    save('second');
    save('third');
    // The wait on the thread it replaces took 1.5 s for each.
    expect(performance.now() - from).toBeLessThan(1_000);
    expect(readFileSync(file, 'utf8')).toBe('first');
    expect(now()).toBe('third');
    vi.advanceTimersByTime(2_000);
    held = false;
    vi.advanceTimersByTime(1_000);
    expect(readFileSync(file, 'utf8')).toBe('third');
    vi.advanceTimersByTime(60_000);
    expect(readdirSync(dir)).toEqual(['workspaces.json']);
  });

  it('an older save that waited never lands over a newer one', () => {
    save('old');
    held = false;
    save('new');
    vi.advanceTimersByTime(60_000);
    expect(readFileSync(file, 'utf8')).toBe('new');
    expect(readdirSync(dir)).toEqual(['workspaces.json']);
  });

  it('gives way to what another process wrote meanwhile, and does not bring a deleted file back', () => {
    save('mine');
    writeFileSync(file, 'theirs');
    held = false;
    expect(now()).toBe('theirs');
    vi.advanceTimersByTime(60_000);
    expect(readFileSync(file, 'utf8')).toBe('theirs');
    held = true;
    save('mine again');
    held = false;
    rmSync(file);
    vi.advanceTimersByTime(60_000);
    expect(readdirSync(dir)).toEqual([]);
  });

  it('quitting while it waits puts it in place, or leaves it for the next start', () => {
    save('at quit');
    const waits: number[] = [];
    finishPlacing((ms) => {
      waits.push(ms);
      if (waits.length === 3) held = false;
    });
    expect(readFileSync(file, 'utf8')).toBe('at quit');
    held = true;
    utimesSync(file, new Date(1_700_000_000_000), new Date(1_700_000_000_000));
    save('still held');
    waits.length = 0;
    finishPlacing((ms) => void waits.push(ms));
    expect(waits.reduce((a, b) => a + b, 0)).toBeLessThanOrEqual(1_500);
    expect(readFileSync(`${file}.next`, 'utf8')).toBe('still held');
  });

  it('a line added while a rewrite waits is added to the rewrite', () => {
    save('a\n');
    appendFileSync(newestOf(file, 'win32'), 'b\n');
    held = false;
    vi.advanceTimersByTime(1_000);
    expect(readFileSync(file, 'utf8')).toBe('a\nb\n');
  });

  it('a save whose temp file was held at first moves to `.next`, so a crash keeps it', () => {
    const scanned = `${file}.scanned.tmp`;
    let open = true;
    writeFileSync(scanned, 'newest');
    placeFile(scanned, file, { platform: 'win32', move: (a, b) => {
      if (open && a === scanned) throw Object.assign(new Error('EBUSY'), { code: 'EBUSY' });
      move(a, b);
    } });
    expect(existsSync(`${file}.next`)).toBe(false);
    open = false;
    vi.advanceTimersByTime(20);
    expect(readFileSync(`${file}.next`, 'utf8')).toBe('newest');
    expect(now()).toBe('newest');
  });

  it('before files are moved away: what waits, and what a crash left, goes in place; still held, it says so', () => {
    save('mine');
    const left = path.join(dir, 'friends.json');
    writeFileSync(left, 'old');
    utimesSync(left, 1, 1);
    writeFileSync(`${left}.next`, 'left by a crash');
    writeFileSync(path.join(dir, 'gone.json.next'), 'of a deleted file');
    const land = (): void => landWaiting(dir, { platform: 'win32', move, wait: () => undefined });
    expect(land).toThrow('workspaces.json');
    expect(now()).toBe('mine');
    held = false;
    land();
    expect(readdirSync(dir).sort()).toEqual(['friends.json', 'workspaces.json']);
    expect(readFileSync(left, 'utf8')).toBe('left by a crash');
    expect(readFileSync(file, 'utf8')).toBe('mine');
  });

  it('another error is thrown at once, and so is a held file elsewhere than on Windows', () => {
    const gone = (): void => {
      throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' });
    };
    expect(() => placeFile('a', file, { platform: 'win32', move: gone })).toThrow('ENOENT');
    expect(() => placeFile('a', file, { platform: 'darwin', move })).toThrow('EPERM');
  });
});

describe('a crash between the write and the rename', () => {
  it('the next start reads the save that waited, unless the file is newer or gone', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'place-crash-'));
    const file = path.join(dir, 'workspaces.json');
    writeFileSync(file, 'not archived');
    writeFileSync(`${file}.next`, 'archived');
    const at = (f: string, s: number): void => utimesSync(f, s, s);
    at(file, 1_000);
    at(`${file}.next`, 2_000);
    expect(newestOf(file, 'win32')).toBe(`${file}.next`);
    at(file, 3_000);
    expect(newestOf(file, 'win32')).toBe(file);
    rmSync(file);
    expect(newestOf(file, 'win32')).toBe(file);
    // A half-written temp file is never read.
    writeFileSync(`${file}.123.1.tmp`, '{"work');
    expect(newestOf(file, 'win32')).toBe(file);
    rmSync(dir, { recursive: true, force: true });
  });
});

describe('deleting a folder with a junction in it', () => {
  it('takes the junction, never what it leads to', async () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'junction-'));
    const [wt, outside] = [path.join(dir, 'wt'), path.join(dir, 'outside')];
    for (const d of [path.join(wt, 'node_modules', 'pkg'), path.join(outside, 'deep')]) mkdirSync(d, { recursive: true });
    writeFileSync(path.join(outside, 'deep', 'kept.txt'), 'kept');
    writeFileSync(path.join(wt, 'node_modules', 'pkg', 'a.js'), '1');
    symlinkSync(outside, path.join(wt, 'node_modules', 'linked'), 'junction');
    symlinkSync(outside, path.join(wt, 'linked'), 'junction');
    await deleteFolderInBackground(wt);
    await deletesSettled();
    expect(existsSync(wt)).toBe(false);
    expect(readdirSync(dir)).toEqual(['outside']);
    expect(readFileSync(path.join(outside, 'deep', 'kept.txt'), 'utf8')).toBe('kept');
    rmSync(dir, { recursive: true, force: true });
  });

  it('a deleted chat’s folder that keeps a worktree: a junction up out of it is not followed', async () => {
    const dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'junction-chat-')));
    const [chat, wt] = [path.join(dir, 'chat'), path.join(dir, 'chat', 'work', 'wt')];
    mkdirSync(wt, { recursive: true });
    writeFileSync(path.join(chat, 'notes.md'), 'x');
    writeFileSync(path.join(dir, 'other-chat.txt'), 'kept');
    symlinkSync(dir, path.join(chat, 'up'), 'junction');
    await clearFolder(chat, [wt]);
    expect(readdirSync(chat)).toEqual(['work']);
    expect(existsSync(wt)).toBe(true);
    expect(readFileSync(path.join(dir, 'other-chat.txt'), 'utf8')).toBe('kept');
    rmSync(dir, { recursive: true, force: true });
  });
});
