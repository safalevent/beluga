import { appendFileSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { appendSoon, placeFile, readNewest, saveNow, saveSoon, savedFile, savedLines } from '../src/core/place-file.js';

describe('a save the thread does not wait for', () => {
  let dir: string;
  let file: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'save-soon-'));
    file = path.join(dir, 'new', 'state.json');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });

  it('is read at once, and the last of many is the one on the disk', async () => {
    for (let i = 0; i <= 50; i++) saveSoon(file, () => `${i}`);
    expect(readNewest(file)).toBe('50');
    await savedFile(file);
    expect(readFileSync(file, 'utf8')).toBe('50');
    expect(readdirSync(path.dirname(file))).toEqual(['state.json']);
  });

  it('never lands on a newer one written on the thread meanwhile', async () => {
    for (let i = 0; i < 20; i++) {
      saveSoon(file, () => `old ${i}`);
      // At every moment of the older one's way.
      for (let turn = 0; turn < i; turn++) await new Promise((r) => setImmediate(r));
      if (i % 2) {
        saveSoon(file, () => `new ${i}`);
        saveNow(file);
      } else {
        const tmp = path.join(dir, 'tmp');
        writeFileSync(tmp, `new ${i}`);
        await savedFile(file);
        placeFile(tmp, file);
      }
      expect(readFileSync(file, 'utf8')).toBe(`new ${i}`);
      await new Promise((r) => setTimeout(r, 5));
      expect(readNewest(file)).toBe(`new ${i}`);
    }
  });

  it('says when a write failed, and tries it again', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    // A file where its folder goes.
    writeFileSync(path.dirname(file), 'x');
    saveSoon(file, () => 'kept');
    await expect(savedFile(file)).rejects.toThrow();
    expect(readNewest(file)).toBe('kept');
    rmSync(path.dirname(file));
    await vi.advanceTimersByTimeAsync(5000);
    await savedFile(file);
    expect(readFileSync(file, 'utf8')).toBe('kept');
  });
});

describe('lines added to a log the thread does not wait for', () => {
  let dir: string;
  let log: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(os.tmpdir(), 'append-soon-'));
    log = path.join(dir, 'dms', 'friend.jsonl');
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
    rmSync(dir, { recursive: true, force: true });
  });
  /** Each line once, where it first is: one can be there twice when it was read during its write. */
  const inLog = (text: string): string[] => [...new Set(text.split('\n').filter(Boolean))];
  const upTo = (n: number): string[] => Array.from({ length: n }, (_, i) => `line ${i}`);

  it('all of them, in order, whoever reads the log meanwhile', async () => {
    for (let i = 0; i < 100; i++) {
      appendSoon(log, `line ${i}\n`);
      if (i % 10 === 0) await new Promise((r) => setImmediate(r));
      if (i % 25 === 0) expect(inLog(readNewest(log))).toEqual(upTo(i + 1));
    }
    await savedLines(log);
    expect(inLog(readFileSync(log, 'utf8'))).toEqual(upTo(100));
  });

  it('says when they could not be written, and tries again without a torn line', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    writeFileSync(path.dirname(log), 'x');
    appendSoon(log, 'line 0\n');
    await expect(savedLines(log)).rejects.toThrow();
    rmSync(path.dirname(log));
    appendSoon(log, 'line 1\n');
    await vi.advanceTimersByTimeAsync(5000);
    await savedLines(log);
    appendFileSync(log, 'line 2\n');
    expect(inLog(readFileSync(log, 'utf8'))).toEqual(upTo(3));
  });
});
