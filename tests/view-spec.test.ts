import { describe, expect, it } from 'vitest';
import { parseText, parseView, readView } from '../src/shared/view-spec.js';
import { initialState, resolveControls } from '../src/shared/view-controls.js';
import { DEMO_CUSTOMERS } from '../src/agent/mock-views.js';

const ok = (text: string, type?: Parameters<typeof parseView>[1]) => {
  const r = parseView(text, type);
  if (!r.ok) throw new Error(r.error);
  return r.view;
};

describe('beluga-view blocks', () => {
  it('reads a table and infers what its columns hold', () => {
    const view = ok(JSON.stringify({ title: 'Users', data: [{ id: 1, email: 'a@b.c', created_at: '2026-10-01T10:00:00Z', status: 'active', site: 'https://x.dev', color: '#ff0000', paid: true }] }));
    expect(view.type).toBe('table');
    expect(Object.fromEntries(view.columns.map((c) => [c.key, c.type]))).toEqual({ id: 'number', email: 'text', created_at: 'datetime', status: 'badge', site: 'url', color: 'color', paid: 'bool' });
    expect(view.pageSize).toBe(10);
  });

  it('reads near-misses kindly and says what is wrong', () => {
    const v = ok(JSON.stringify({ type: 'graph', chart: 'Spline', curve: 'smoothed', data: [{ x: 1, y: 2 }], y: 'y' }));
    expect([v.type, v.chart, v.curve, v.series]).toEqual(['chart', 'line', 'smooth', [{ key: 'y' }]]);
    const bad = parseView(JSON.stringify({ type: 'chart' }));
    expect(bad.ok ? '' : bad.error).toBe('a chart needs "data" or a "source"');
    const cut = parseView('{"type": "table", "data": [{"a": 1');
    expect(!cut.ok && cut.incomplete).toBe(true);
  });
});

describe('rows from text', () => {
  it('reads JSON, JSON lines, TSV and lines', () => {
    expect(parseText('{"data": [{"a": 1}], "total": 9}').rows).toEqual([{ a: 1 }]);
    expect(parseText('{"a":1}\n{"a":2}\n').rows).toEqual([{ a: 1 }, { a: 2 }]);
    expect(parseText('name\tsize\nx\t10\n').rows).toEqual([{ name: 'x', size: 10 }]);
    expect(parseText('hello\nworld', 'lines').rows).toEqual([{ line: 'hello' }, { line: 'world' }]);
  });

  it('reads a table lined up with spaces (ps, docker ps)', () => {
    const { rows, columns } = parseText('PID   TTY      TIME     CMD\n123   ttys001  0:00.10  node server.js --port 3000\n9     ??       1:02.00  launchd\n');
    expect(columns).toEqual(['PID', 'TTY', 'TIME', 'CMD']);
    expect(rows[0]).toEqual({ PID: 123, TTY: 'ttys001', TIME: '0:00.10', CMD: 'node server.js --port 3000' });
  });
});

describe('controls Claude sets up', () => {
  const view = (() => {
    const r = readView(DEMO_CUSTOMERS);
    if (!r.ok) throw new Error(r.error);
    return r.view;
  })();

  it('a control fills its {{slot}} in the source', () => {
    const r = readView({ type: 'table', source: { kind: 'command', command: './report.sh --region {{region}}' }, controls: [{ id: 'region', type: 'buttons', options: ['EU', 'US'] }] });
    if (!r.ok) throw new Error(r.error);
    expect(resolveControls(r.view, initialState(r.view)).params).toEqual({ region: 'EU' });
  });
});
