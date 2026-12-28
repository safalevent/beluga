import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { blackboxPaths, readJournal } from '../src/core/blackbox/paths.js';
import { Recorder } from '../src/core/blackbox/recorder.js';
import { makeReport } from '../src/core/blackbox/report.js';

describe('the black box on disk', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'beluga-box-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('reads a journal a crash cut short', () => {
    const file = path.join(dir, 'cut.jsonl');
    writeFileSync(file, '{"version":"2","pid":7,"startedAt":5}\n{"t":9,"kind":"log","text":"ok"}\n{"t":10,"kind":"lo');
    expect(readJournal(file)).toEqual({ version: '2', pid: 7, startedAt: 5, savedAt: 9, entries: [{ t: 9, kind: 'log', text: 'ok' }] });
  });
});

describe('a problem report', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'beluga-report-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('has the black box, incidents and the log, with secrets, the home folder and the environment left out', () => {
    const home = '/Users/someone';
    const paths = blackboxPaths(path.join(dir, 'logs'));
    mkdirSync(paths.incidents, { recursive: true });
    writeFileSync(path.join(paths.logs, 'daemon.log'), `2026-11-03T10:00:00Z listening\n2026-11-03T10:00:01Z cloned ${home}/Projects/app with ghp_abcdefghijklmnopqrstuvwxyz123456\n`);
    writeFileSync(
      path.join(paths.incidents, 'report.20261103.json'),
      JSON.stringify({ header: { event: 'Allocation failed - JavaScript heap out of memory', commandLine: ['node', `${home}/cli.js`], nodejsVersion: 'v24' }, javascriptStack: { message: 'oom' }, environmentVariables: { ANTHROPIC_API_KEY: 'sk-ant-very-secret-value' }, sharedObjects: ['/usr/lib/x'] }),
    );
    writeFileSync(path.join(paths.incidents, '1-exit.json'), JSON.stringify({ kind: 'exit', at: 1, status: 'signal: 9 (SIGKILL)' }));
    const r = new Recorder(10);
    r.record('error', `Error: password=hunter2 at ${home}/x.ts`);
    const made = makeReport({ version: '2.1.0', recorder: r, paths, home, now: Date.UTC(2026, 10, 3, 12) });
    const text = readFileSync(made.path, 'utf8');
    expect(made.path).toBe(path.join(paths.reports, 'beluga-report-2026-11-03-12-00-00.json'));
    expect(text).not.toContain(home);
    expect(text).not.toContain('ghp_abcdefghijklmnopqrstuvwxyz123456');
    expect(text).not.toContain('hunter2');
    expect(text).not.toContain('sk-ant-very-secret-value');
    expect(text).not.toContain('commandLine');
    expect(text).not.toContain('sharedObjects');
    expect(text).toContain('~/Projects/app');
    expect(text).toContain('heap out of memory');
    expect(made.summary).toMatchObject({ version: '2.1.0', problems: 2 });
    expect(existsSync(made.path)).toBe(true);
  });
});

