import { expect, it } from 'vitest';
import { balance } from '../scripts/test-balance.mjs';

it('CI’s parts have each file exactly once, the same on every machine, and the slow ones apart', () => {
  const files = Array.from({ length: 41 }, (_, i) => ({ file: `tests/${i}.test.ts`, shared: i % 2 === 0 }));
  const times = { 'tests/3.test.ts': 30, 'tests/8.test.ts': 30, 'tests/9.test.ts': 30 };
  const parts = balance(files, 4, times);
  expect(parts.flat().map((f) => f.file).sort()).toEqual(files.map((f) => f.file).sort());
  expect(parts.filter((p) => p.some((f) => f.file in times))).toHaveLength(3);
  expect(balance([...files].reverse(), 4, times)).toEqual(parts);
});
