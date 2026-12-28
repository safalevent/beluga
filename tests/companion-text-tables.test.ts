import { describe, expect, it } from 'vitest';
import { tableView } from '../src/shared/render/md-table.js';
import { looksLikeTable, readTextTable } from '../src/shared/render/text-table.js';

/**
 * Tables Claude writes as text (BLG-71): read into rows and columns, sent to the phone as a table
 * view (never a "code · N lines" chip), and kept monospaced when they don't read cleanly.
 */

// How October compares with the Sept 30 forecast (as Claude answered it in revenue-forecast-from-stripe).
const FORECAST_BOX = [
  '┌──────────────┬────────────┬────────────┬──────────┐',
  '│ Week         │ Forecast   │ Actual     │ Diff     │',
  '├──────────────┼────────────┼────────────┼──────────┤',
  '│ Oct 1–7      │ $6,900     │ $7,240     │ +4.9%    │',
  '│ Oct 8–14     │ $7,100     │ $7,380     │ +3.9%    │',
  '│ Oct 15–21    │ $7,300     │ $6,810     │ -6.7%    │',
  '│ Oct 22–24    │ $3,200     │ $3,050     │ -4.7%    │',
  '├──────────────┼────────────┼────────────┼──────────┤',
  '│ **October**  │ $24,500    │ $24,480    │ -0.1%    │',
  '└──────────────┴────────────┴────────────┴──────────┘',
].join('\n');

describe('reading a table written as text', () => {
  it('box drawing: heading, rows (a rule between them is fine), emphasis gone', () => {
    const t = readTextTable(FORECAST_BOX)!;
    expect(t.columns).toEqual(['Week', 'Forecast', 'Actual', 'Diff']);
    expect(t.rows).toHaveLength(5);
    expect(t.rows[4]).toEqual(['October', '$24,500', '$24,480', '-0.1%']);
    // As a view, with the same table as Markdown tables: money and percentages are numbers.
    const view = tableView(t)!;
    expect(view.columns.map((c) => c.type)).toEqual(['text', 'currency', 'currency', 'text']);
    // Changes keep their signs as written.
    expect(view.rows[0]).toMatchObject({ Week: 'Oct 1–7', Forecast: 6900, Actual: 7240, Diff: '+4.9%' });
  });

  it('what isn’t a table isn’t one; a box that doesn’t read still looks like one', () => {
    expect(readTextTable('Run it with a | b\nthen c\nand d')).toBeUndefined();
    const ragged = ['┌──────┬──────┐', '│ Name │ Note │', '├──────┼──────┤', '│ a    │ one  │', '│ b    │ two  │ extra │', '└──────┴──────┘'].join('\n');
    expect(readTextTable(ragged)).toBeUndefined();
    expect(looksLikeTable(ragged)).toBe(true);
    expect(looksLikeTable('just\nsome\nwords')).toBe(false);
  });
});
