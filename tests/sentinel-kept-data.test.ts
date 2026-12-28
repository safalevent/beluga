import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { brief, setup } from './sentinel-fakes.js';

/** Kept data (BLG-392): what a sentinel keeps, to look at in Beluga and take out to a file. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});
const T = Date.UTC(2026, 9, 28, 9);

describe('what a sentinel keeps', () => {
  function kept() {
    const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-kept-'));
    dirs.push(home);
    // Its clock an hour after the run: documents are kept 14 days, so the real date would age them out.
    const s = setup({ home, now: () => T + 60 * 60_000 });
    const sn = s.sentinels.create(brief);
    const run = s.sentinels.addHistory(sn.id, { by: 'schedule', trigger: { kind: 'schedule', summary: 'On its schedule' }, state: 'done', startedAt: T, endedAt: T + 1000, headline: 'Kept it', steps: sn.steps.map((st) => ({ id: st.id, state: 'done' as const })), tasks: [] }, { outputs: ['token=sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789 and more'], report: '# Today\n\nAll good.' });
    s.sentinels.demoKeep(sn.id, run.id, [{ name: 'issues', label: 'Open issues', better: 'down', value: 9 }, { name: 'jobs', label: 'Jobs', better: 'none', columns: ['job', 'log'], columnTypes: [{ key: 'log', type: 'html', name: '{{job}}.html' }], rows: [{ job: 'deploy', log: '<p>done</p>' }] }]);
    return { ...s, sn, run, home };
  }

  it('reads a run’s file for the viewer: a step’s output redacted, by its step’s name; a document as kept', () => {
    const k = kept();
    const step = k.sentinels.runFile(k.run.id, 'step-1.txt');
    expect(step).toMatchObject({ name: `${k.sn.steps[0]!.name}.txt`, mime: 'text/plain', runId: k.run.id });
    expect(step.text).not.toContain('sk-ant-api03');
    expect(k.sentinels.runFile(k.run.id, 'report.md')).toMatchObject({ name: 'Report.md', mime: 'text/markdown', text: '# Today\n\nAll good.' });
    expect(k.sentinels.runFile(k.run.id, 'files/deploy.html')).toMatchObject({ name: 'deploy.html', mime: 'text/html', text: '<p>done</p>' });
    // Nothing else of the run's folder can be named.
    expect(() => k.sentinels.runFile(k.run.id, 'trigger.json')).toThrow(/no longer kept/);
    expect(() => k.sentinels.runFile(k.run.id, '../sentinel.json')).toThrow(/no longer kept/);
  });
});
