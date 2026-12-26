import { tool, toolSuite } from './tool-kit.js';
import { z } from 'zod';
import type { DashboardTools, ToolTile } from './types.js';
import { TILE_INFO, TILE_KINDS } from '../core/sentinel/dashboard-model.js';
import { CREATURE_TINTS } from '../shared/creature.js';

/**
 * Dashboards and numbers as Claude's tools (server `beluga_dashboard`, docs/sentinel.md §10), in
 * your own runs only: the numbers sentinels keep (metric_list, metric_read, so "what were
 * subscribers a month ago" works in any chat), your dashboards and their tiles, and inside a
 * sentinel's run, sentinel_measure to keep a number it found.
 */

export const DASHBOARD_TOOL_NAMES = ['sentinel_measure', 'dashboard_list', 'dashboard_create', 'dashboard_update', 'dashboard_remove', 'dashboard_add_tile', 'dashboard_update_tile', 'dashboard_move_tile', 'dashboard_remove_tile', 'metric_list', 'metric_read'].map((n) => `mcp__beluga_dashboard__${n}`);

const dashboard = z.string().min(1).max(80).describe('The dashboard’s id (dashboard_list) or its name');
const sentinel = z.string().min(1).max(80).describe('The whale’s id or name');
const metric = z.string().min(1).max(80).describe('The metric’s name (metric_list), like subscribers');
const compare = z.enum(['previous', 'day', 'week', 'month']);

const TILE = {
  width: z.union([z.literal(1), z.literal(2), z.literal(3), z.literal(4), z.literal(6)]).optional().describe('Columns of six: a number 1, a series, table or output 3 (4 or 6 for wide ones)'),
  height: z.union([z.literal(1), z.literal(2)]).optional().describe('2: tall, twice the room (a long report, a big chart)'),
  title: z.string().max(80).optional().describe('Its own title (a divider’s words); the metric’s label when none'),
  sentinel: sentinel.optional().describe('The whale a tile draws from: a number’s, table’s or goal’s, the one that speaks (says), whose days or runs it shows (days, status; status without one shows all)'),
  metric: metric.optional().describe('A number’s, table’s or output’s metric; a series tile’s series metric (its kept array)'),
  metrics: z.array(z.object({ sentinel, metric })).max(8).optional().describe('A series tile’s metrics over time, one or several'),
  goal: z.number().positive().optional().describe('A goal tile: the number it is on its way to. Ask the user for it, or say which one you took'),
  by: z.string().min(1).max(80).optional().describe('A share or rank of rows: the column that names the parts (found when left out)'),
  of: z.string().min(1).max(80).optional().describe('A share or rank of rows: the column of numbers that says how much (left out: the first one, or how often each part comes)'),
  chart: z.enum(['line', 'area', 'bar']).optional().describe('How a series tile draws'),
  step: z.string().min(1).max(80).optional().describe('An output tile’s step: its id or name (an Ask Claude, Call a service or Run a script step); it shows that step’s latest output'),
  show: z.enum(['auto', 'markdown', 'tree', 'table', 'text']).optional().describe('How an output tile shows it: auto, Markdown, a JSON tree, a table, or plain text'),
  text: z.enum(['headline', 'report']).optional().describe('A text tile: the whale’s last headline, or its last report'),
  compare: compare.optional().describe('Pin this tile’s compare; none follows the dashboard’s'),
  desktop: z.boolean().optional().describe('true: it lies on the user’s desktop too, in a small window that shows it as it is now ("put it on my desktop"); false takes it off. Only when they ask or say yes'),
  columns: z
    .array(z.object({ key: z.string().min(1).max(80).describe('The column (metric_list shows them)'), label: z.string().max(80).optional().describe('Its heading'), hidden: z.boolean().optional().describe('Out of the grid (an opened row still shows it)') }))
    .max(40)
    .optional()
    .describe('A table tile’s columns: in this order first, renamed or hidden; the rest follow as they come. [] gives them back. Use it to keep a big column (html_content) out of the grid without changing the query'),
};

/** `chart` is what a series tile was called: still taken. */
const KIND = z.preprocess((v) => (v === 'chart' ? 'series' : v), z.enum(TILE_KINDS));

function guarded(fn: () => string): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  try {
    return Promise.resolve({ content: [{ type: 'text', text: fn() }] });
  } catch (err) {
    return Promise.resolve({ content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true });
  }
}

export function createDashboardToolDefs(d: DashboardTools) {
  const measure = d.measure;
  return [
    ...(measure
      ? [
          tool(
            'sentinel_measure',
            'Keep a number this whale run found ("the channel has 1,204 subscribers"): its name (subscribers), the value, and its unit (count, currency:USD, percent, ms, bytes, plain). The run’s Keep the numbers step keeps it with the run’s time; it shows on the whale’s page and dashboards, compared with the past. Only real numbers you looked up, never a guess.',
            { name: z.string().min(1).max(60), value: z.union([z.number(), z.string().max(40, 'value is one number (a JSON number, or text up to 40 characters like "1,204" or "$3.20"); put words in label')]), unit: z.string().max(20).optional(), label: z.string().max(80).optional() },
            (a) => guarded(() => measure(a.name, a.value, a.unit, a.label)),
          ),
        ]
      : []),
    tool('dashboard_list', 'The user’s dashboards, each with its tiles (their ids, what each shows, how wide) and what it compares with.', {}, () => guarded(() => d.list())),
    tool('dashboard_create', 'Make a new, empty dashboard (a tab on the Pod page’s Dashboards), then add tiles to it.', { name: z.string().trim().min(1).max(60) }, (a) => guarded(() => d.create(a.name))),
    tool('dashboard_update', 'Rename a dashboard, give it another colour, or change what every tile on it compares with.', { dashboard, name: z.string().trim().min(1).max(60).optional(), compare: compare.optional(), colour: z.enum(CREATURE_TINTS).optional().describe('Its own colour') }, ({ dashboard: ref, colour, ...patch }) => guarded(() => d.update(ref, { ...patch, ...(colour ? { tint: colour } : {}) }))),
    tool('dashboard_remove', 'Delete a dashboard (only when the user asks): its tiles go, the numbers stay with their whales.', { dashboard }, (a) => guarded(() => d.remove(a.dashboard))),
    tool(
      'dashboard_add_tile',
`Add a tile to a dashboard. Kinds: ${TILE_KINDS.map((k) => `${k} (${TILE_INFO[k].hint.replace(/^./, (c) => c.toLowerCase())})`).join('; ')}. Tiles name a whale and what it keeps, never a query, a URL or a key. A dashboard is for what is read at a glance: numbers, goals, shares, trends, days. Leave raw answers and long reports (output, text) in the whale’s chat unless the user asks for them here.`,
      { dashboard, kind: KIND, ...TILE },
      ({ dashboard: ref, ...t }) => guarded(() => d.addTile(ref, t as ToolTile)),
    ),
    tool(
      'dashboard_update_tile',
      'Change a tile: only the fields given change (compare: null follows the dashboard’s again).',
      { dashboard, tile: z.string().min(1).max(40).describe('The tile’s id (dashboard_list)'), ...TILE, compare: compare.nullable().optional() },
      ({ dashboard: ref, tile: tileId, ...patch }) => guarded(() => d.updateTile(ref, tileId, patch)),
    ),
    tool(
      'dashboard_move_tile',
      'Move a tile: to a spot on the six-column grid (column 0-5 and row, from 0; a tile there goes below it, the rest stay put), or to a place among the others (index, 0 is first; the board flows in that order again).',
      { dashboard, tile: z.string().min(1).max(40), index: z.number().int().min(0).max(100).optional(), column: z.number().int().min(0).max(5).optional(), row: z.number().int().min(0).max(1000).optional() },
      (a) => guarded(() => d.moveTile(a.dashboard, a.tile, a.row !== undefined ? { col: a.column ?? 0, row: a.row } : (a.index ?? 0))),
    ),
    tool('dashboard_remove_tile', 'Take a tile off a dashboard (the number stays kept).', { dashboard, tile: z.string().min(1).max(40) }, (a) => guarded(() => d.removeTile(a.dashboard, a.tile))),
    tool('metric_list', 'Every number the user’s whales keep: by whale, each metric’s name, label, unit, which way is good and its last value.', {}, () => guarded(() => d.metricList())),
    tool(
      'metric_read',
      'A metric’s points over time (two years at most), oldest first: to answer "what were subscribers a month ago" or to see a trend.',
      { sentinel, name: metric, since: z.string().max(40).optional().describe('From when: a date (2026-09-01) or a time back (7d, 4w, 3 months); none: all of it') },
      (a) => guarded(() => d.metricRead(a.sentinel, a.name, a.since)),
    ),
  ];
}

export function createDashboardTools(d: DashboardTools) {
  return toolSuite({ name: 'beluga_dashboard', version: '0.1.0', tools: createDashboardToolDefs(d) });
}
