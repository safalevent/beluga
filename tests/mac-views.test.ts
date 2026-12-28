import { describe, expect, it } from 'vitest';
import { tableRows, tableView } from '../packages/mac/src/components/views/md-table.js';
import { hasCellRefs, splitCellRefs } from '../src/shared/render/cell-refs.js';
import { readTaskKeys } from '../src/shared/task-refs.js';

describe('a beluga-tasks block', () => {
  it('reads one key per line, upper-cased, each once', () => {
    expect(readTaskKeys('BLG-12\n- task:blg-3 the login\n\nBLG-12\nnot a key')).toEqual(['BLG-12', 'BLG-3']);
  });
});

describe('a plain Markdown table', () => {
  const el = (tagName: string, children: unknown[]) => ({ type: 'element', tagName, children });
  const txt = (value: string) => ({ type: 'text', value });
  const tr = (tag: string, cells: string[]) => el('tr', cells.map((c) => el(tag, [txt(c)])));
  const table = el('table', [el('thead', [tr('th', ['Provider', 'Rate', 'p95', 'Fee'])]), el('tbody', [tr('td', ['Stripe', '97.7%', '412 ms', '$0.30']), tr('td', ['Adyen', '98.1%', '388 ms', '$0.25'])])]);

  it('reads as numbers that sort and chart, units said once', () => {
    const view = tableView(tableRows(table as never)!)!;
    expect(view.rows[0]).toEqual({ Provider: 'Stripe', Rate: 97.7, p95: 412, Fee: 0.3 });
    expect(view.columns.map((c) => [c.key, c.type, c.unit])).toEqual([['Provider', 'text', undefined], ['Rate', 'number', '%'], ['p95', 'number', 'ms'], ['Fee', 'currency', undefined]]);
  });
});

describe('refs in a table cell', () => {
  it('leaves words, bad keys, other prefixes and refs inside words alone', () => {
    for (const t of ['working again: page wiring', 'task:not a key', 'badge:done', 'subtask:BLG-1', 'https://x.dev/task:BLG-1']) expect(splitCellRefs(t)).toEqual([{ text: t }]);
    expect(hasCellRefs('task:BLG-1')).toBe(true);
    expect(hasCellRefs('no refs: here')).toBe(false);
  });
});
