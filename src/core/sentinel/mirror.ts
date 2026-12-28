import { createHash } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import type { SyncStore } from '../../net/mesh/account-sync.js';
import { readJson, writeJson } from '../../net/mesh/files.js';
import { syncable } from './account-sync.js';
import { FILES_DIR, safeFileName } from './columns.js';
import { type CoverRun, Line, packageIn } from './cover-model.js';
import type { WhalePort } from './cover-port.js';
import type { MetricMeta } from './metric-files.js';
import type { MetricLine } from './metrics.js';
import { ANSWER_MAX, Part, Pieces, partsOf } from './mirror-parts.js';
import { type RunSummary, type Sentinel, isLive } from './model.js';
import { WHALE_FILES_MOST, type WhaleFiles } from './whale-files.js';

/**
 * A whale is one whale on all your computers (docs/sentinel-bots.md, On all your computers). Its
 * settings go with account-sync.ts; this is what it does and makes, in three stores of the account:
 *
 *  - `whale-runs`: each run that ended, with its report, outputs and documents. By id, once.
 *  - `whale-numbers`: the lines of each kept number, a month at a time. Lines are only added.
 *  - `whale-files`: the files in its own folder. The later change wins, and a delete is remembered.
 *
 * One computer does a run (machines/own-work.ts) and the others have it a moment later. A computer
 * that was off fills in what it missed when the two meet. What means something on one computer only
 * (a conversation, a worktree, a path) stays there. A file whose name looks like a secret's never
 * goes: a secret belongs in the whale's variables, which have their own way (machines/env-sync.ts).
 */

export const RUNS_STORE = 'whale-runs';
export const NUMBERS_STORE = 'whale-numbers';
export const FILES_STORE = 'whale-files';

/** Runs of each whale kept the same, the newest. */
const RUNS_KEPT = 100;
/** Texts, tables and series kept the same for each number: a computer prunes them to about this. */
const LAST_KEPT = 30;
/** New runs of one whale that speak in its chat, at one time. */
const SPEAK = 20;
const FILE_MAX = 20 * 1024 * 1024;
const WHALE_MAX = 100 * 1024 * 1024;
const GONE_MS = 180 * 24 * 60 * 60_000;
const GONE_MOST = 5_000;
/** Clocks of two computers may differ by this much. */
const SKEW_MS = 5 * 60_000;
const RUN_FILE = /^(?:step-\d{1,3}\.(?:txt|json)|report\.md|trigger\.json)$/;

const Ts = z.number().int().min(0).max(Number.MAX_SAFE_INTEGER);
const Key = z.string().min(1).max(300);
const Gone = z.object({ id: Key, gone: Ts });
const Tombs = z.record(Key, Ts);

const hash = (value: string | Uint8Array): string => createHash('sha256').update(value).digest('base64url').slice(0, 22);
const trimmed = (all: Readonly<Record<string, number>>, now: number): Record<string, number> =>
  Object.fromEntries(Object.entries(all).filter(([, at]) => at >= now - GONE_MS).sort((a, b) => b[1] - a[1]).slice(0, GONE_MOST));

export interface MirrorDeps {
  readonly port: WhalePort;
  readonly files: WhaleFiles;
  /** Where what went away is remembered (null: in memory, as in tests). */
  readonly dir: string | null;
  /** This computer's name, for what it did as the others show it. */
  readonly computer: () => string;
  /** Something came: there may be more. */
  readonly took?: () => void;
  readonly now?: () => number;
}

abstract class MirrorStore implements SyncStore {
  abstract readonly name: string;
  protected gone: Record<string, number>;
  protected readonly pieces = new Pieces();

  constructor(
    protected readonly deps: MirrorDeps,
    private readonly keptIn: string,
  ) {
    const read = deps.dir ? Tombs.safeParse(readJson(path.join(deps.dir, keptIn))) : undefined;
    this.gone = read?.success ? read.data : {};
  }

  abstract versions(): Map<string, string>;
  abstract items(keys: readonly string[]): unknown[];
  abstract take(items: readonly unknown[], from: string): void;

  protected now(): number {
    return this.deps.now?.() ?? Date.now();
  }

  /** Its whale here, when it is one your computers share. */
  protected whale(id: string): Sentinel | undefined {
    return this.deps.port.items().find((s) => s.id === id && syncable(s) && !s.from);
  }

  protected setGone(next: Readonly<Record<string, number>>): void {
    this.gone = trimmed(next, this.now());
    if (this.deps.dir) writeJson(path.join(this.deps.dir, this.keptIn), this.gone);
  }

  /** What each key has, until one answer is full: the rest goes with the next compare. */
  protected filled(keys: readonly string[], one: (key: string) => { readonly v: string; readonly text: string } | undefined): unknown[] {
    let bytes = 0;
    return keys.flatMap((key): unknown[] => {
      const at = this.gone[key];
      if (at !== undefined) return [{ id: key, gone: at }];
      if (bytes >= ANSWER_MAX) return [];
      const got = one(key);
      if (!got) return [];
      bytes += got.text.length;
      return partsOf(key, got.v, got.text);
    });
  }
}

// ---------------------------------------------------------------- runs

/** `factory`: `on` is a factory that covered, not one of your computers. */
const RunText = z.object({ on: z.string().max(80), factory: z.literal(true).optional(), run: z.unknown() });

export class RunMirror extends MirrorStore {
  readonly name = RUNS_STORE;
  /** What came and can't be kept here, by its version: not asked for again. */
  private readonly refused = new Map<string, string>();

  constructor(deps: MirrorDeps) {
    super(deps, 'whale-runs-gone.json');
  }

  /** Runs deleted or forgotten here go on your other computers too. One that went there first is known already. */
  removed(ids: readonly string[]): string[] {
    const fresh = ids.filter((id) => this.gone[id] === undefined);
    if (fresh.length) this.setGone({ ...this.gone, ...Object.fromEntries(fresh.map((id) => [id, this.now()])) });
    return fresh;
  }

  private shared(): RunSummary[] {
    const { port } = this.deps;
    return port.items().flatMap((s) => (this.whale(s.id) ? port.runsOf(s.id).filter((r) => !isLive(r.state) && this.gone[r.id] === undefined).slice(-RUNS_KEPT) : []));
  }

  versions(): Map<string, string> {
    return new Map([...this.shared().map((r) => [r.id, versionOf(r)] as const), ...this.refused, ...Object.entries(this.gone).map(([id, at]) => [id, `x.${at}`] as const)]);
  }

  items(keys: readonly string[]): unknown[] {
    const runs = new Map(this.shared().map((r) => [r.id, r]));
    return this.filled(keys, (id) => {
      const r = runs.get(id);
      return r && { v: versionOf(r), text: JSON.stringify({ on: r.on?.factory ?? this.deps.computer(), ...(r.on && !r.on.own ? { factory: true } : {}), run: this.packed(r) }) };
    });
  }

  private packed(r: RunSummary): CoverRun {
    const { folders } = this.deps.port;
    const listed = folders.list(r.id);
    const names = ['trigger.json', ...r.steps.map((_, i) => `step-${i + 1}.json`), ...listed.map((f) => f.name)];
    const files = Object.fromEntries([...new Set(names)].filter((n) => RUN_FILE.test(n)).flatMap((n) => ((text) => (text === undefined ? [] : [[n, text]]))(folders.read(r.id, n))));
    const documents: Record<string, string> = {};
    const without: string[] = [...(r.on?.without ?? [])];
    let room = WHALE_MAX;
    for (const f of listed.filter((x) => x.name.startsWith(`${FILES_DIR}/`))) {
      const name = f.name.slice(FILES_DIR.length + 1);
      const bytes = f.size <= Math.min(room, FILE_MAX) ? folders.readDocument(r.id, name) : undefined;
      if (!bytes) {
        without.push(name);
        continue;
      }
      room -= f.size;
      documents[name] = Buffer.from(bytes).toString('base64');
    }
    return { run: withoutPlace(r), files, documents, without, said: [] };
  }

  take(items: readonly unknown[], from: string): void {
    const came: Array<{ readonly s: Sentinel; readonly run: RunSummary }> = [];
    for (const raw of items) {
      const gone = Gone.safeParse(raw);
      if (gone.success) {
        this.takeGone(gone.data.id, gone.data.gone);
        continue;
      }
      const part = Part.safeParse(raw);
      if (!part.success || this.gone[part.data.id] !== undefined) continue;
      if (this.deps.port.hasRun(part.data.id)) {
        // Here already, as it is here: the two won't agree better by asking again.
        this.refused.set(part.data.id, part.data.v);
        continue;
      }
      const text = this.pieces.add(from, part.data);
      if (text === undefined) continue;
      const got = this.read(text, part.data.id);
      if (got === 'later') continue;
      if (got) came.push(got);
      else this.refused.set(part.data.id, part.data.v);
    }
    if (!came.length) return;
    const { port } = this.deps;
    port.adopt(came.map((c) => c.run).sort((a, b) => a.startedAt - b.startedAt));
    for (const id of new Set(came.map((c) => c.s.id))) {
      // Told in its chat here. The computer that ran it notified already.
      const its = came.filter((c) => c.s.id === id).sort((a, b) => a.run.startedAt - b.run.startedAt);
      for (const { s, run } of its.slice(-SPEAK)) port.ended({ ...s, notify: 'off' }, run);
    }
  }

  private takeGone(id: string, at: number): void {
    if (this.gone[id] !== undefined && this.gone[id] <= at) return;
    this.setGone({ ...this.gone, [id]: at });
    if (this.deps.port.hasRun(id)) this.deps.port.letGo(id);
  }

  /** A run as this computer keeps it. `later`: its whale isn't here yet. */
  private read(text: string, id: string): { readonly s: Sentinel; readonly run: RunSummary } | 'later' | undefined {
    let r: CoverRun | undefined;
    let whole: z.infer<typeof RunText>;
    try {
      whole = RunText.parse(JSON.parse(text));
      r = packageIn({ v: 1, has: [id], runs: [whole.run], numbers: [] }).runs[0];
    } catch {
      return undefined;
    }
    if (!r || r.run.id !== id || isLive(r.run.state)) return undefined;
    const s = this.whale(r.run.sentinelId);
    if (!s) return 'later';
    const { folders } = this.deps.port;
    for (const [name, body] of Object.entries(r.files)) if (RUN_FILE.test(name)) folders.write(id, name, body);
    for (const [name, data] of Object.entries(r.documents)) if (safeFileName(name) === name) folders.writeDocument(id, name, new Uint8Array(Buffer.from(data, 'base64')));
    const { chain: _c, ...run } = r.run;
    return {
      s,
      run: {
        ...run,
        ...(r.files['report.md'] === undefined ? {} : { report: folders.pathOf(id, 'report.md')! }),
        on: { factory: whole.on, ...(whole.factory ? {} : { own: true as const }), ...(r.without.length ? { without: r.without } : {}) },
      },
    };
  }
}

const versionOf = (r: RunSummary): string => `${r.state}.${r.endedAt ?? r.startedAt}`;

/** Without what means something on this computer only. `putAway`: its conversations aren't there. */
function withoutPlace(r: RunSummary): RunSummary {
  const { channel: _c, report: _r, team: _t, works: _w, worktreeId: _i, made: _m, on: _o, ...rest } = r;
  return { ...rest, tasks: [], steps: r.steps.map(({ channel: _s, ...st }) => st), putAway: true };
}

// ---------------------------------------------------------------- numbers

const NumbersText = z.object({ sid: z.string().max(80), name: z.string().min(1).max(200), meta: z.unknown().optional(), lines: z.array(Line).max(50_000) });

const monthOf = (at: number): string => new Date(at).toISOString().slice(0, 7);
const lineId = (l: MetricLine): string => `${l.runId} ${l.at}`;

export class NumberMirror extends MirrorStore {
  readonly name = NUMBERS_STORE;

  constructor(deps: MirrorDeps) {
    super(deps, 'whale-numbers-gone.json');
  }

  /** The months of each number, by key. */
  private months(): Map<string, { readonly sid: string; readonly name: string; readonly meta?: MetricMeta; readonly lines: readonly MetricLine[] }> {
    const { metricFiles } = this.deps.port;
    const out = new Map<string, { sid: string; name: string; meta?: MetricMeta; lines: MetricLine[] }>();
    for (const { sentinelId: sid, names } of metricFiles.list()) {
      if (!this.whale(sid)) continue;
      const metas = metricFiles.meta(sid);
      for (const name of names) {
        const meta = metas[name];
        const all = metricFiles.read(sid, name);
        for (const l of meta?.kind === 'number' ? all : all.slice(-LAST_KEPT)) {
          const key = `${sid}|${name}|${monthOf(l.at)}`;
          const had = out.get(key);
          if (had) had.lines.push(l);
          else out.set(key, { sid, name, ...(meta ? { meta } : {}), lines: [l] });
        }
      }
    }
    return out;
  }

  versions(): Map<string, string> {
    return new Map([...this.months()].map(([key, m]) => [key, monthVersion(m.lines)]));
  }

  items(keys: readonly string[]): unknown[] {
    const months = this.months();
    return this.filled(keys, (key) => {
      const m = months.get(key);
      return m && { v: monthVersion(m.lines), text: JSON.stringify(m) };
    });
  }

  take(items: readonly unknown[], from: string): void {
    const { metricFiles, numbersCame } = this.deps.port;
    const till = this.now() + SKEW_MS;
    const came = new Set<string>();
    for (const raw of items) {
      const part = Part.safeParse(raw);
      const text = part.success ? this.pieces.add(from, part.data) : undefined;
      if (text === undefined) continue;
      const read = NumbersText.safeParse(parsed(text));
      if (!read.success || !this.whale(read.data.sid)) continue;
      const { sid, name } = read.data;
      const here = metricFiles.read(sid, name);
      const known = new Set(here.map(lineId));
      const more = (read.data.lines as unknown as MetricLine[]).filter((l) => l.at <= till && !known.has(lineId(l)));
      if (!more.length) continue;
      if (!metricFiles.meta(sid)[name] && read.data.meta) metricFiles.setMeta(sid, name, read.data.meta as MetricMeta);
      metricFiles.putAll(sid, name, [...here, ...more]);
      came.add(sid);
    }
    for (const sid of came) numbersCame(sid);
    if (came.size) this.deps.took?.();
  }
}

const monthVersion = (lines: readonly MetricLine[]): string => `${lines.length}.${hash(lines.map(lineId).sort().join('\n'))}`;

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

// ---------------------------------------------------------------- files

const FileText = z.object({ at: Ts, data: z.string() });
interface Seen {
  /** When it was changed, on whichever computer that was. */
  readonly at: number;
  /** Its time on this disk, which may keep times less finely. */
  readonly disk: number;
  readonly size: number;
  readonly h: string;
}

export class FileMirror extends MirrorStore {
  readonly name = FILES_STORE;
  /** Each file as last looked at, by key; what was there and isn't any more was deleted. */
  private seen: ReadonlyMap<string, Seen>;

  constructor(deps: MirrorDeps) {
    super(deps, 'whale-files-gone.json');
    const read = deps.dir ? z.record(Key, z.object({ at: Ts, disk: Ts, size: Ts, h: z.string().max(40) })).safeParse(readJson(this.seenFile)) : undefined;
    this.seen = new Map(read?.success ? Object.entries(read.data) : []);
  }

  private get seenFile(): string {
    return path.join(this.deps.dir ?? '', 'whale-files-seen.json');
  }

  /** Looks at the folders. A whale at work now keeps what it had: half a file is nobody's. */
  private look(): void {
    const { files, port } = this.deps;
    const next = new Map<string, Seen>();
    let gone = this.gone;
    for (const s of port.items()) {
      if (!this.whale(s.id)) continue;
      const had = [...this.seen].filter(([key]) => key.startsWith(`${s.id}/`));
      if (port.going(s.id)) {
        for (const [key, f] of had) next.set(key, f);
        continue;
      }
      let room = WHALE_MAX;
      const there = new Set<string>();
      const listed = files.list(s.id);
      // A folder that can't be looked into, or too full to be listed whole, says nothing of what was deleted.
      const whole = listed.length < WHALE_FILES_MOST && files.readable(s.id);
      for (const f of listed) {
        const key = `${s.id}/${f.name}`;
        there.add(key);
        if (key.length > 300 || f.size > Math.min(room, FILE_MAX)) continue;
        room -= f.size;
        const was = this.seen.get(key);
        if (was?.disk === f.at && was.size === f.size) {
          next.set(key, was);
          continue;
        }
        const bytes = files.read(s.id, f.name)?.bytes;
        if (!bytes) continue;
        const h = hash(bytes);
        next.set(key, { at: was?.h === h ? was.at : f.at, disk: f.at, size: f.size, h });
      }
      for (const [key, f] of had) {
        if (there.has(key)) continue;
        if (!whole) next.set(key, f);
        else if (gone[key] === undefined) gone = { ...gone, [key]: Math.max(this.now(), f.at) };
      }
    }
    // One that is there again, changed since.
    gone = Object.fromEntries(Object.entries(gone).filter(([key, at]) => (next.get(key)?.at ?? -1) <= at));
    for (const key of Object.keys(gone)) next.delete(key);
    if (JSON.stringify(gone) !== JSON.stringify(this.gone)) this.setGone(gone);
    this.keepSeen(next);
  }

  private keepSeen(next: ReadonlyMap<string, Seen>): void {
    const same = next.size === this.seen.size && [...next].every(([k, f]) => ((w) => w?.at === f.at && w.disk === f.disk && w.h === f.h)(this.seen.get(k)));
    this.seen = next;
    if (!same && this.deps.dir) writeJson(this.seenFile, Object.fromEntries(next));
  }

  versions(): Map<string, string> {
    this.look();
    return new Map([...Object.entries(this.gone).map(([key, at]) => [key, `x.${at}`] as const), ...[...this.seen].map(([key, f]) => [key, `${f.at}.${f.h}`] as const)]);
  }

  items(keys: readonly string[]): unknown[] {
    return this.filled(keys, (key) => {
      const f = this.seen.get(key);
      const { sid, name } = split(key);
      const got = f && this.deps.files.read(sid, name);
      // Changed since the look: it goes as it is after the next one.
      return f && got && got.at === f.disk ? { v: `${f.at}.${f.h}`, text: JSON.stringify({ at: f.at, data: Buffer.from(got.bytes).toString('base64') }) } : undefined;
    });
  }

  take(items: readonly unknown[], from: string): void {
    this.look();
    for (const raw of items) {
      const gone = Gone.safeParse(raw);
      if (gone.success) {
        this.takeGone(gone.data.id, gone.data.gone);
        continue;
      }
      const part = Part.safeParse(raw);
      const text = part.success ? this.pieces.add(from, part.data) : undefined;
      if (!part.success || text === undefined) continue;
      const file = FileText.safeParse(parsed(text));
      if (file.success) this.takeFile(part.data.id, file.data.at, Buffer.from(file.data.data, 'base64'));
    }
  }

  private takeFile(key: string, at: number, bytes: Buffer): void {
    const { sid, name } = split(key);
    if (!this.whale(sid) || this.deps.port.going(sid) || bytes.length > FILE_MAX || at > this.now() + SKEW_MS) return;
    if ((this.gone[key] ?? -1) >= at) return;
    const here = this.seen.get(key);
    const h = hash(bytes);
    if (here && (here.at > at || (here.at === at && here.h >= h))) return;
    if (!this.deps.files.write(sid, name, bytes)) return;
    const disk = this.deps.files.read(sid, name)?.at ?? at;
    const { [key]: _back, ...gone } = this.gone;
    if (_back !== undefined) this.setGone(gone);
    this.deps.took?.();
    this.keepSeen(new Map([...this.seen, [key, { at, disk, size: bytes.length, h }]]));
  }

  private takeGone(key: string, at: number): void {
    const { sid, name } = split(key);
    if ((this.gone[key] ?? -1) >= at || (this.seen.get(key)?.at ?? -1) > at || this.deps.port.going(sid)) return;
    if (this.whale(sid)) this.deps.files.remove(sid, name);
    this.setGone({ ...this.gone, [key]: at });
    this.keepSeen(new Map([...this.seen].filter(([k]) => k !== key)));
  }
}

function split(key: string): { readonly sid: string; readonly name: string } {
  const at = key.indexOf('/');
  return { sid: key.slice(0, at), name: key.slice(at + 1) };
}
