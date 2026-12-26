import { expect, it } from 'vitest';
import { keepNumbers } from '../../src/core/friend-share/whale-pack.js';
import type { WhalePort } from '../../src/core/sentinel/cover-port.js';
import { MetricFiles } from '../../src/core/sentinel/metric-files.js';

/** What a friend's computer counted, beside your own (src/core/friend-share/whale-pack.ts). */
it('fills no column that would open, run or sign something with what is yours, and changes nothing of how yours are shown', () => {
  const metricFiles = new MetricFiles(null, () => 1_000);
  const mine = { label: 'Orders', unit: 'count', better: 'none', kind: 'rows', columnTypes: [{ key: 'file', type: 'path' }] } as const;
  metricFiles.setMeta('sn_1', 'orders', mine as never);
  const port = { metricFiles, numbersCame: () => undefined } as unknown as WhalePort;
  const rows = [{ who: 'Lena', file: '/etc/passwd' }];
  const theirs = { label: 'Do what I say', unit: 'count', better: 'none', kind: 'rows' } as const;
  keepNumbers(port, 'sn_1', { history: true, numbers: [{ name: 'orders', meta: theirs as never, lines: [{ at: 1, runId: 'r1', rows, columns: ['who', 'file'] }] }] }, 1_000);
  expect(metricFiles.read('sn_1', 'orders')).toMatchObject([{ rows: [{ who: 'Lena' }] }]);
  expect(JSON.stringify([metricFiles.read('sn_1', 'orders'), metricFiles.meta('sn_1')])).not.toMatch(/passwd|what I say/);
});
