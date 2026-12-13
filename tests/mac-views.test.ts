import { describe, expect, it } from 'vitest';
import { contrast, formatBytes, formatCell, headingOf, inkOn, parseColor, toCsv, toHex, toHtmlTable, toMarkdownTable, toneOf } from '../packages/mac/src/components/views/format.js';
import { readInline } from '../packages/mac/src/components/views/inline-model.js';
import { tableRows, tableView } from '../packages/mac/src/components/views/md-table.js';
import { hasCellRefs, splitCellRefs } from '../src/shared/render/cell-refs.js';
import { planChart } from '../packages/mac/src/components/views/chart-model.js';
import type { Column } from '../src/shared/view-spec.js';
import { MAX_TASK_CARDS, readTaskKeys } from '../src/shared/task-refs.js';

const col = (key: string, type: Column['type'] = 'number'): Column => ({ key, type });

describe('how cells read', () => {
  it('numbers, money, bytes, percentages and ids', () => {
    expect(formatCell(48210, col('revenue', 'currency'))).toMatch(/48,210$/);
    expect(formatCell(19.5, col('price', 'currency'))).toMatch(/19\.50$/);
    expect(formatBytes(1_536_000)).toBe('1.5 MB');
    expect(formatCell(0.462, col('share', 'percent'))).toBe('46.2%');
    expect(formatCell(1001, col('id'))).toBe('1001');
    expect(formatCell(12345, col('count'))).toBe('12,345');
    expect(formatCell(true, col('ok', 'bool'))).toBe('Yes');
  });

  it('headings, badges and CSV', () => {
    expect(headingOf({ key: 'created_at' })).toBe('Created at');
    expect(headingOf({ key: 'totalCount' })).toBe('Total Count');
    expect([toneOf('Failed'), toneOf('paid'), toneOf('pending'), toneOf('blue')]).toEqual(['critical', 'good', 'warning', 'neutral']);
    expect(toCsv([{ a: 'x, y', b: 1 }], [col('a', 'text'), col('b')])).toBe('a,b\n"x, y",1');
  });

  it('a table copies as Markdown and HTML, the way it reads', () => {
    const cols = [col('name', 'text'), col('revenue', 'currency'), col('ok', 'bool')];
    const rows = [{ name: 'a | b', revenue: 48210, ok: true }, { name: '<x>', revenue: null, ok: false }];
    expect(toMarkdownTable(rows, cols)).toBe(['| Name | Revenue | Ok |', '| --- | ---: | :---: |', `| a \\| b | ${formatCell(48210, cols[1]!)} | Yes |`, '| <x> |  | No |'].join('\n'));
    const html = toHtmlTable(rows, cols);
    expect(html).toMatch(/^<table><thead><tr><th>Name<\/th><th style="text-align:right">Revenue<\/th>/);
    expect(html).toContain('<td>&lt;x&gt;</td><td style="text-align:right"></td>');
  });

  it('colors', () => {
    expect(parseColor('#fff')).toEqual({ r: 255, g: 255, b: 255, a: 1 });
    expect(toHex(parseColor('rgb(42, 120, 214)')!)).toBe('#2a78d6');
    expect(toHex(parseColor('hsl(0 100% 50%)')!)).toBe('#ff0000');
    expect(contrast({ r: 0, g: 0, b: 0 }, { r: 255, g: 255, b: 255 })).toBeCloseTo(21);
    expect(inkOn(parseColor('#eda100')!)).toBe('#111111');
    expect(inkOn(parseColor('#1d1d1f')!)).toBe('#ffffff');
  });
});

describe('what a chart draws', () => {
  const columns = [col('day', 'date'), col('card'), col('wallet'), col('share', 'percent')];
  const rows = [
    { day: '2026-10-02', card: 5, wallet: 1, share: 0.2 },
    { day: '2026-10-01', card: 3, wallet: 2, share: 0.4 },
  ];

  it('dates along the bottom, in order; guessed series share one measure', () => {
    const plan = planChart({ series: [] }, columns, rows);
    expect(plan.x).toBe('day');
    expect(plan.time).toBe(true);
    expect(plan.series.map((s) => s.key)).toEqual(['card', 'wallet']);
    expect(plan.rows.map((r) => r.day)).toEqual(['2026-10-01', '2026-10-02']);
  });

  it('long rows become one series per group, past eight folded into Other', () => {
    const long = Array.from({ length: 10 }, (_, i) => ({ day: '2026-10-01', service: `s${i}`, n: 10 - i }));
    const plan = planChart({ series: [{ key: 'n' }], group: 'service', x: 'day' }, [col('day', 'date'), col('service', 'text'), col('n')], long);
    expect(plan.series.map((s) => s.key)).toEqual(['s0', 's1', 's2', 's3', 's4', 's5', 's6', 'Other']);
    expect(plan.rows[0]).toMatchObject({ s0: 10, Other: 3 + 2 + 1 });
  });
});

describe('inline elements', () => {
  it('a color on its own is the color; prefixes say the rest', () => {
    expect(readInline('#3987e5')).toEqual({ kind: 'color', value: '#3987e5' });
    expect(readInline('colors:#fff, #000')).toEqual({ kind: 'colors', values: ['#fff', '#000'] });
    expect(readInline('badge:failed')).toEqual({ kind: 'badge', text: 'failed' });
    expect(readInline('kbd:cmd+shift+p')).toEqual({ kind: 'kbd', keys: ['⌘', '⇧', 'p'] });
    expect(readInline('kbd:⌘K')).toEqual({ kind: 'kbd', keys: ['⌘', 'K'] });
    expect(readInline('progress:3/8')).toMatchObject({ kind: 'progress', ratio: 0.375, label: '3/8' });
    expect(readInline('progress:72%')).toMatchObject({ ratio: 0.72, label: '72%' });
    expect(readInline('delta:+38ms bad')).toEqual({ kind: 'delta', text: '+38ms', dir: 1, good: false });
    expect(readInline('delta:-12%')).toEqual({ kind: 'delta', text: '-12%', dir: -1, good: false });
    expect(readInline('spark:1,2,3')).toEqual({ kind: 'spark', values: [1, 2, 3] });
    expect(readInline('time:2026-10-22T09:30:00Z')).toEqual({ kind: 'time', at: Date.UTC(2026, 9, 22, 9, 30), dateOnly: false });
    expect(readInline('task:blg-12')).toEqual({ kind: 'task', key: 'BLG-12' });
  });

  it('anything else stays code', () => {
    for (const t of ['npm test', 'color:banana', 'progress:lots', 'spark:1', '#zzz', 'time:soon', 'a:b', 'task:BLG', 'task:12', 'task:the login bug']) expect(readInline(t)).toBeUndefined();
  });
});

describe('a beluga-tasks block', () => {
  it('reads one key per line, upper-cased, each once', () => {
    expect(readTaskKeys('BLG-12\n- task:blg-3 the login\n\nBLG-12\nnot a key')).toEqual(['BLG-12', 'BLG-3']);
  });

  it('reads a JSON array of keys or of objects with a key', () => {
    expect(readTaskKeys('["BLG-1", {"key": "BLG-2"}, 7, "nope"]')).toEqual(['BLG-1', 'BLG-2']);
    // Half-streamed JSON reads as lines meanwhile.
    expect(readTaskKeys('["BLG-1",\n "BLG-2')).toEqual(['BLG-1', 'BLG-2']);
  });

  it('keeps at most a screenful', () => {
    expect(readTaskKeys(Array.from({ length: 50 }, (_, i) => `BLG-${i + 1}`).join('\n'))).toHaveLength(MAX_TASK_CARDS);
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

  it('stays as written with links in it, or with one row', () => {
    const linked = el('table', [el('thead', [tr('th', ['a', 'b'])]), el('tbody', [tr('td', ['1', '2']), el('tr', [el('td', [el('a', [txt('x')])]), el('td', [txt('y')])])])]);
    expect(tableRows(linked as never)).toBeUndefined();
    expect(tableRows(el('table', [el('thead', [tr('th', ['a', 'b'])]), el('tbody', [tr('td', ['1', '2'])])]) as never)).toBeUndefined();
  });

  it('a board key the words linked stays a view: it reads as a task ref', () => {
    const keyed = el('table', [el('thead', [tr('th', ['Task', 'State'])]), el('tbody', [tr('td', ['x', 'done']), el('tr', [el('td', [{ type: 'element', tagName: 'a', properties: { href: 'beluga-task:BLG-72' }, children: [txt('BLG-72')] }]), el('td', [txt('working')])])])]);
    expect(tableRows(keyed as never)?.rows[1]).toEqual(['task:BLG-72', 'working']);
  });

  // A comparison as Claude wrote it in wt-voice-dictation: the phone showed its pipes, as no view took the empty corner.
  it('a comparison with an empty corner is a view, its corner left blank', () => {
    const view = tableView({
      columns: ['', 'Phone (Settings › Voice)', 'Mac app (Settings › Voice)'],
      rows: [
        ['Applies to', "The microphone in the phone's Ask sheet", "The Mac's mic button and talk shortcut"],
        ["Where it's saved", 'On the phone', 'In the Mac app, on that Mac'],
      ],
    })!;
    expect(view.columns.map((c) => c.key)).toEqual(['Column 1', 'Phone (Settings › Voice)', 'Mac app (Settings › Voice)']);
    expect(view.columns.map(headingOf)).toEqual(['', 'Phone (Settings › Voice)', 'Mac app (Settings › Voice)']);
    expect(view.rows[1]).toMatchObject({ 'Column 1': "Where it's saved", 'Phone (Settings › Voice)': 'On the phone' });
    // Two blank headings stay apart; a heading never given still reads from its key.
    expect(tableView({ columns: ['', '', 'n'], rows: [['a', 'b', '1']] })!.columns.map((c) => c.key)).toEqual(['Column 1', 'Column 2', 'n']);
    expect(headingOf({ key: 'created_at' })).toBe('Created at');
  });
});

describe('refs in a table cell', () => {
  it('cuts a task ref from the words after it', () => {
    expect(splitCellRefs('task:RAT-2204: link agents to their traces')).toEqual([{ ref: { kind: 'task', key: 'RAT-2204' }, raw: 'task:RAT-2204' }, { text: ': link agents to their traces' }]);
  });

  it('finds a worktree and a plan among words', () => {
    expect(splitCellRefs('in worktree:wt-12fa812d-4ef, then plan:pl_0123456789ab.')).toEqual([
      { text: 'in ' },
      { ref: { kind: 'worktree', id: 'wt-12fa812d-4ef' }, raw: 'worktree:wt-12fa812d-4ef' },
      { text: ', then ' },
      { ref: { kind: 'plan', id: 'pl_0123456789ab' }, raw: 'plan:pl_0123456789ab' },
      { text: '.' },
    ]);
  });

  it('leaves words, bad keys, other prefixes and refs inside words alone', () => {
    for (const t of ['working again: page wiring', 'task:not a key', 'badge:done', 'subtask:BLG-1', 'https://x.dev/task:BLG-1']) expect(splitCellRefs(t)).toEqual([{ text: t }]);
    expect(hasCellRefs('task:BLG-1')).toBe(true);
    expect(hasCellRefs('no refs: here')).toBe(false);
  });
});
