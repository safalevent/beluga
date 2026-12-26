import { z } from 'zod';
import { safeFileName, FILES_DIR } from '../sentinel/columns.js';
import { type CoverRun, packageIn } from '../sentinel/cover-model.js';
import type { WhalePort } from '../sentinel/cover-port.js';
import { inertLine, inertText } from '../sentinel/inert.js';
import { cleanWords } from '../sentinel/mask.js';
import type { MetricMeta } from '../sentinel/metric-files.js';
import type { MetricLine } from '../sentinel/metrics.js';
import { BETTER, METRIC_KINDS, type RunSummary } from '../sentinel/model.js';
import { MetricColumnSchema, MetricNameSchema, MetricUnitSchema } from '../sentinel/schema.js';
import { isSecretPath } from '../shares.js';
import { WHALE_PIECE, WHALE_PIECES } from './protocol.js';

/**
 * A run of a shared whale on its way to the other person: its summary, its report and outputs, its
 * documents and the numbers it kept. What leaves has no secret in it that Beluga knows of, and nothing
 * that means something on this computer only. What arrives is another person's: checked, its size
 * bounded, and made so that nothing in it opens a file or runs a source here when it is shown.
 */

/** What one package holds, about. */
const PACK_MAX = Math.floor(WHALE_PIECE * WHALE_PIECES * 0.7);
/** Numbers from before it was shared, per metric. */
const HISTORY_LINES = 2_000;
/** One file of a run, at most. */
const FILE_MAX = 4 * 1024 * 1024;
const FILE = /^(?:step-\d{1,3}\.(?:txt|json)|report\.md|trigger\.json)$/;

export interface WhaleNumbers {
  readonly name: string;
  readonly meta?: MetricMeta;
  readonly lines: readonly MetricLine[];
}
export interface WhalePack {
  readonly run?: CoverRun;
  readonly numbers: readonly WhaleNumbers[];
  /** Numbers from before: their runs aren't in it. */
  readonly history: boolean;
}

const REACHES: ReadonlySet<string> = new Set(['action', 'storage', 'path', 'image']);
const Cell = z.union([z.string().max(100_000), z.number(), z.boolean(), z.null()]);
const Line = z.object({
  at: z.number(),
  runId: z.string().max(80),
  value: z.number().optional(),
  rows: z.array(z.record(z.string().max(200), Cell)).max(500).optional(),
  columns: z.array(z.string().max(200)).max(200).optional(),
  series: z.array(z.object({ x: z.string().max(400), y: z.number() })).max(1000).optional(),
  output: z.object({ text: z.string().max(64 * 1024), format: z.enum(['markdown', 'json', 'text']) }).optional(),
});
const Meta = z.object({
  label: z.string().max(200),
  unit: MetricUnitSchema,
  better: z.enum(BETTER),
  kind: z.enum(METRIC_KINDS),
  // A button runs a whale of the one who looks at the table, and a storage object or a path is opened with what they have: none comes from another person.
  columnTypes: z.array(MetricColumnSchema).max(40).transform((c) => c.filter((x) => !REACHES.has(x.type))).optional(),
});
const Pack = z.object({
  v: z.literal(1),
  run: z.unknown().optional(),
  history: z.boolean(),
  numbers: z.array(z.object({ name: MetricNameSchema, meta: Meta.optional().catch(undefined), lines: z.array(z.unknown()).max(20_000) })).max(200),
});

/** Every string in it, cleaned. */
function cleaned(value: unknown, vars: Readonly<Record<string, string>>): unknown {
  if (typeof value === 'string') return cleanWords(value, vars);
  if (Array.isArray(value)) return value.map((v) => cleaned(v, vars));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, cleaned(v, vars)]));
  return value;
}

const numbersOf = (port: WhalePort, sid: string, keep: (l: MetricLine) => boolean, most: number): WhaleNumbers[] => {
  const meta = port.metricFiles.meta(sid);
  const names = port.metricFiles.list().find((m) => m.sentinelId === sid)?.names ?? [];
  return names.flatMap((name) => {
    const lines = port.metricFiles.read(sid, name).filter(keep).slice(-most);
    return lines.length ? [{ name, ...(meta[name] ? { meta: meta[name] } : {}), lines }] : [];
  });
};

/** The numbers it kept before it was shared. */
export function packHistory(port: WhalePort, sid: string, secrets: Readonly<Record<string, string>>): string | undefined {
  // Without what an agent wrote: that was for its owner alone.
  const numbers = numbersOf(port, sid, (l) => l.output === undefined, HISTORY_LINES);
  return numbers.length ? fitting({ v: 1, history: true, numbers: cleaned(numbers, secrets) as WhaleNumbers[] }) : undefined;
}

/** Fewer lines, until it fits. */
function fitting(pack: { readonly v: 1; readonly history: boolean; readonly numbers: readonly WhaleNumbers[] }): string {
  const text = JSON.stringify(pack);
  if (text.length <= PACK_MAX || !pack.numbers.some((n) => n.lines.length > 1)) return text.length <= PACK_MAX ? text : JSON.stringify({ ...pack, numbers: [] });
  return fitting({ ...pack, numbers: pack.numbers.map((n) => ({ ...n, lines: n.lines.slice(-Math.ceil(n.lines.length / 2)) })) });
}

/** One run with all it left; its documents while they fit. */
export function packRun(port: WhalePort, r: RunSummary, secrets: Readonly<Record<string, string>>, said: CoverRun['said'] = []): string {
  const { folders } = port;
  const listed = folders.list(r.id);
  const names = ['trigger.json', ...r.steps.map((_, i) => `step-${i + 1}.json`), ...listed.map((f) => f.name).filter((n) => !n.startsWith(`${FILES_DIR}/`))];
  let room = PACK_MAX;
  const files: Record<string, string> = {};
  // The report first, then the rest while there is room.
  for (const name of [...new Set(names)].filter((n) => FILE.test(n)).sort((a, b) => Number(b === 'report.md') - Number(a === 'report.md'))) {
    const saved = folders.read(r.id, name);
    const text = name === 'trigger.json' && saved !== undefined ? withoutThought(saved) : saved;
    if (text === undefined) continue;
    const clean = cleanWords(text, secrets);
    const cut = clean.length > room / 2 ? `${clean.slice(0, Math.floor(room / 2))}\n…` : clean;
    files[name] = cut;
    room -= JSON.stringify(cut).length;
  }
  const documents: Record<string, string> = {};
  const without: string[] = [];
  for (const f of listed.filter((x) => x.name.startsWith(`${FILES_DIR}/`))) {
    const name = f.name.slice(FILES_DIR.length + 1);
    const bytes = f.size * 1.4 < room / 2 && !isSecretPath(name) ? folders.readDocument(r.id, name) : undefined;
    if (!bytes) {
      without.push(name);
      continue;
    }
    documents[name] = Buffer.from(cleanDocument(bytes, secrets)).toString('base64');
    room -= documents[name].length;
  }
  const numbers = cleaned(numbersOf(port, r.sentinelId, (l) => l.runId === r.id, 500), secrets) as WhaleNumbers[];
  const body = { v: 1, history: false, run: { run: cleaned(withoutPlace(r), secrets), files, documents, without, said: cleaned(said, secrets) }, numbers };
  const text = JSON.stringify(body);
  return text.length <= WHALE_PIECE * WHALE_PIECES * 0.95 ? text : JSON.stringify({ ...body, run: { ...body.run, files: files['report.md'] ? { 'report.md': files['report.md'].slice(0, 100_000) } : {}, documents: {}, without: [...without, ...Object.keys(documents)] }, numbers: [] });
}

/** What started it, without the thought behind it. Undefined: it doesn't read. */
function withoutThought(json: string): string | undefined {
  try {
    const { thought: _t, ...trigger } = JSON.parse(json) as Record<string, unknown>;
    return `${JSON.stringify(trigger, null, 2)}\n`;
  } catch {
    return undefined;
  }
}

/** A document that is text, cleaned as a report is; any other goes as it is. */
function cleanDocument(bytes: Uint8Array, secrets: Readonly<Record<string, string>>): Uint8Array {
  try {
    return Buffer.from(cleanWords(new TextDecoder('utf-8', { fatal: true }).decode(bytes), secrets));
  } catch {
    return bytes;
  }
}

/** A run without what means something on this computer only (its chats, worktrees and folders, who ran it, what its agent opened), and without the thought behind it, which may be about a chat. */
function withoutPlace(r: RunSummary): RunSummary {
  const { channel: _c, report: _r, team: _t, works: _w, worktreeId: _i, on: _o, ranBy: _b, ...rest } = r;
  const { thought: _h, ...trigger } = r.trigger;
  return { ...rest, trigger, tasks: [], steps: r.steps.map(({ channel: _s, looked: _l, tried: _d, ...st }) => st), putAway: true };
}

/** What came: anything that doesn't read is left out. Undefined: none of it does. */
export function readPack(text: string): WhalePack | undefined {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    return undefined;
  }
  const p = Pack.safeParse(raw);
  if (!p.success) return undefined;
  const runId = (p.data.run as { readonly run?: { readonly id?: unknown } } | undefined)?.run?.id;
  let run: CoverRun | undefined;
  if (typeof runId === 'string') {
    try {
      run = packageIn({ v: 1, has: [runId], runs: [p.data.run], numbers: [] }).runs[0];
    } catch {
      return undefined;
    }
  }
  const numbers = p.data.numbers.map((n) => ({ name: n.name, ...(n.meta ? { meta: n.meta as MetricMeta } : {}), lines: n.lines.flatMap((l) => { const one = Line.safeParse(l); return one.success ? [one.data as MetricLine] : []; }) }));
  return { ...(run ? { run: inert(run) } : {}), history: p.data.history, numbers: numbers.map((n) => ({ ...n, lines: n.lines.map((l) => (l.output ? { ...l, output: { ...l.output, text: inertText(l.output.text) } } : l)) })) };
}

const inert = (r: CoverRun): CoverRun => ({
  ...r,
  run: { ...r.run, headline: inertLine(r.run.headline), ...(r.run.why ? { why: inertLine(r.run.why) } : {}), trigger: { ...r.run.trigger, summary: inertLine(r.run.trigger.summary), ...(r.run.trigger.thought ? { thought: inertLine(r.run.trigger.thought) } : {}) }, steps: r.run.steps.map((s) => ({ ...s, ...(s.why ? { why: inertLine(s.why) } : {}) })) },
  files: Object.fromEntries(Object.entries(r.files).flatMap(([name, text]) => (FILE.test(name) ? [[name, name.endsWith('.json') ? text.slice(0, FILE_MAX) : inertText(text)]] : []))),
  documents: Object.fromEntries(Object.entries(r.documents).filter(([name]) => safeFileName(name) === name && !isSecretPath(name))),
  said: r.said.map((s) => ('tell' in s ? { ...s, tell: inertText(s.tell) } : s)),
});

/** Into the history here: its files, its documents and its line. */
export function keepRun(port: WhalePort, r: CoverRun, sentinelId: string, by: { readonly id: string; readonly name: string }, now: number): RunSummary {
  const { folders } = port;
  const { id } = r.run;
  for (const [name, text] of Object.entries(r.files)) folders.write(id, name, text);
  for (const [name, data] of Object.entries(r.documents)) folders.writeDocument(id, name, new Uint8Array(Buffer.from(data, 'base64')));
  const report = r.files['report.md'] === undefined ? undefined : folders.pathOf(id, 'report.md');
  const { chain: _c, ...run } = r.run;
  const { slot, ...trigger } = run.trigger;
  return {
    ...run,
    sentinelId,
    trigger: { ...trigger, ...(slot !== undefined && slot <= now ? { slot } : {}) },
    startedAt: Math.min(run.startedAt, now),
    ...(run.endedAt !== undefined ? { endedAt: Math.min(run.endedAt, now) } : {}),
    ...(report ? { report } : {}),
    ranBy: by,
  };
}

export function keepNumbers(port: WhalePort, sentinelId: string, pack: WhalePack, now: number): void {
  const { metricFiles } = port;
  const runId = pack.run?.run.id;
  for (const n of pack.numbers) {
    const here = metricFiles.read(sentinelId, n.name);
    const known = new Set(here.map((l) => `${l.runId} ${l.at}`));
    const more = n.lines.filter((l) => l.at <= now && (pack.history || l.runId === runId) && !known.has(`${l.runId} ${l.at}`));
    if (!more.length) continue;
    // How it is shown here stays: theirs counts only for one that is new here.
    const meta = metricFiles.meta(sentinelId)[n.name];
    if (!meta && n.meta) metricFiles.setMeta(sentinelId, n.name, n.meta);
    // And none of their values gets into a column that opens, runs or signs something with what is this person's.
    const reaches = new Set((meta?.columnTypes ?? []).flatMap((c) => (REACHES.has(c.type) ? [c.key] : [])));
    const kept = reaches.size ? more.map((l) => (l.rows ? { ...l, rows: l.rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !reaches.has(k)))) } : l)) : more;
    metricFiles.putAll(sentinelId, n.name, [...here, ...kept].sort((a, b) => a.at - b.at));
  }
  if (pack.numbers.length) port.numbersCame(sentinelId);
}

export const piecesOf = (text: string): string[] => Array.from({ length: Math.max(1, Math.ceil(text.length / WHALE_PIECE)) }, (_, i) => text.slice(i * WHALE_PIECE, (i + 1) * WHALE_PIECE));

