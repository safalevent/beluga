import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { blackboxPaths, readJournal } from '../src/core/blackbox/paths.js';
import { Recorder, type Snapshot } from '../src/core/blackbox/recorder.js';
import { makeReport } from '../src/core/blackbox/report.js';
import { startBlackbox } from '../src/daemon/blackbox.js';
import { waitFor } from './helpers.js';

describe('the black box on disk', () => {
  let dir: string;
  beforeEach(() => {
    dir = mkdtempSync(path.join(tmpdir(), 'beluga-box-'));
  });
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('sets the last run aside, saves on exit, and freezes one copy per burst of problems', async () => {
    const paths = blackboxPaths(dir);
    writeFileSync(paths.current, '{"version":"9.9.8","pid":1,"startedAt":1}\n');
    const r = new Recorder(50);
    const box = startBlackbox({ version: '9.9.9', recorder: r, paths });
    expect(readJournal(paths.previous)?.version).toBe('9.9.8');
    box.incident('uncaught exception', 'Error: boom\n    at x.js:1');
    box.incident('uncaught exception', 'Error: boom again');
    await waitFor(() => readdirSync(paths.incidents).some((f) => f.endsWith('.json')), 5_000);
    const frozen = readdirSync(paths.incidents);
    expect(frozen).toHaveLength(1);
    const snap = JSON.parse(readFileSync(path.join(paths.incidents, frozen[0] ?? ''), 'utf8')) as Snapshot;
    expect(snap.reason).toBe('uncaught exception');
    expect(snap.entries.map((e) => e.kind)).toEqual(['start', 'incident']);
    box.saveNow('exit 1');
    const saved = readJournal(paths.current);
    expect(saved?.version).toBe('9.9.9');
    expect(saved?.entries.map((e) => e.kind)).toEqual(['start', 'incident', 'incident', 'stop']);
    expect(saved?.entries.at(-1)?.text).toBe('exit 1');
    box.stop();
  });

  it('appends only what is new each minute, and rewrites the journal once it grew too big', async () => {
    const paths = blackboxPaths(dir);
    const r = new Recorder(4);
    const box = startBlackbox({ version: '1', recorder: r, paths, everyMs: 20, journalMax: 600 });
    for (let i = 0; i < 3; i++) r.record('log', `line ${i}`);
    // Its next save, however late a busy machine runs it.
    await waitFor(() => readJournal(paths.current)?.entries.at(-1)?.text === 'line 2', 5_000).catch(() => undefined);
    expect(readJournal(paths.current)?.entries.map((e) => e.text)).toEqual(['Beluga 1 started (pid ' + process.pid + ', Node ' + process.version + ', ' + process.platform + ' ' + process.arch + ')', 'line 0', 'line 1', 'line 2']);
    for (let i = 3; i < 30; i++) r.record('log', `line ${i} ${'x'.repeat(40)}`);
    await new Promise((res) => setTimeout(res, 60));
    r.record('log', 'last');
    // Until its save after the burst has rewritten it (a slow disk takes longer than a few saves: BLG-728).
    await waitFor(() => readJournal(paths.current)?.entries.at(-1)?.text === 'last', 5_000).catch(() => undefined);
    box.stop();
    // Rewritten from the ring (4 entries), so the burst before it isn't all there twice.
    const after = readJournal(paths.current)?.entries.map((e) => e.text) ?? [];
    expect(after.length).toBeLessThanOrEqual(5);
    expect(after.at(-1)).toBe('last');
  });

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

