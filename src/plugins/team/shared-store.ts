import { createHash, randomBytes } from 'node:crypto';
import { z } from 'zod';
import { canon } from '../../core/team/crdt.js';
import { JsonFile, readJson } from '../../net/mesh/files.js';

/**
 * What one plugin keeps for one project with its team (`beluga.shared`): keys with JSON values, the
 * same on everyone's computer in the end, whatever order changes arrive in. As a task's fields are
 * (core/team/crdt.ts), each key is last-writer-wins by a Lamport time, then the author, then the
 * copy. What lost to a change made at the same time isn't thrown away: it is kept beside the winner
 * (`older`), so nobody's words are gone. Whether two were made at the same time is exact: each value
 * says how far its writer had seen every copy (`s`, a version vector). It works alone too: sharing
 * is only sending.
 */

export const MAX_KEY = 200;
/** One value, as JSON. */
export const MAX_VALUE = 512 * 1024;
export const MAX_KEYS = 5_000;
/** All of one plugin's values for one project. */
export const MAX_ALL = 16 * 1024 * 1024;
/** Lost values kept for a key, and copies a value says it had seen. */
const KEEP_OLDER = 5;
const KEEP_SEEN = 64;
/** How long a removed key is remembered, so a computer that was away doesn't bring it back. */
const KEEP_REMOVED_MS = 120 * 86_400_000;
/** What Beluga keeps in here itself (claims): no plugin's key starts so. */
export const OWN_PREFIX = '~';
/** A key as it is kept and sent: a plugin's, or one of Beluga's own about it. */
export const MAX_STORED_KEY = MAX_KEY + 20;

const time = z.number().int().min(1).max(Number.MAX_SAFE_INTEGER - 1);
const copyId = z.string().regex(/^[\w-]{1,16}$/);
export const RecSchema = z.object({
  k: z.string().min(1).max(MAX_STORED_KEY),
  /** null: removed. */
  v: z.json(),
  l: time,
  /** Who set it (their id). */
  a: z.string().regex(/^[\w-]{0,40}$/),
  n: z.string().max(80),
  /** The copy it was written in. One copy never uses a time twice, so `l` and `d` name a write. */
  d: copyId,
  at: z.number().int().min(0),
  /** What it was made on top of: the last time of each copy that it had seen for this key. */
  s: z.record(copyId, time).optional(),
});
export type Rec = z.infer<typeof RecSchema>;
const FileSchema = z.object({ v: z.literal(1), d: copyId, recs: z.array(z.unknown()), older: z.record(z.string(), z.array(z.unknown())).default({}) });
/** One that can't be read is left out: never all of them for one. */
const readable = (list: readonly unknown[]): Rec[] => list.flatMap((x) => {
  const r = RecSchema.safeParse(x);
  return r.success ? [r.data] : [];
});

type Stamp = Pick<Rec, 'l' | 'a' | 'd'>;
export const versionOf = (r: Stamp): string => `${r.l}.${r.a}.${r.d}`;
const stampOf = (v: string): Stamp => {
  const [l, a, d] = v.split('.');
  return { l: Number(l) || 0, a: a ?? '', d: d ?? '' };
};
const beats = (x: Stamp, y: Stamp): boolean => (x.l !== y.l ? x.l > y.l : x.a !== y.a ? x.a > y.a : x.d > y.d);
/** Whether `r` was made with `under` seen. */
const builtOn = (r: Rec, under: Rec): boolean => r.d === under.d || (r.s?.[under.d] ?? 0) >= under.l;
/** Whether a write is after a version another copy named. */
const newer = (r: Rec, v: string): boolean => beats(r, stampOf(v));
const sizeOf = (r: Rec): number => r.k.length + JSON.stringify(r.v).length;

/** What a write on top of this one has seen. */
function seenBy(r: Rec): Record<string, number> {
  const all = Object.entries({ ...r.s, [r.d]: Math.max(r.l, r.s?.[r.d] ?? 0) });
  return Object.fromEntries(all.sort((a, b) => b[1] - a[1]).slice(0, KEEP_SEEN));
}

export interface Taken {
  /** It is the value now. */
  readonly won: boolean;
  /** Two were made at the same time: the one that lost, kept (`older`). */
  readonly lost?: Rec;
}

export class SharedStore {
  private readonly recs = new Map<string, Rec>();
  private readonly lost = new Map<string, readonly Rec[]>();
  private readonly file: JsonFile | undefined;
  private bytes = 0;
  private clock = 0;
  private sum: string | undefined;
  /** This copy: new with each file, so what a cleared one wrote is never taken for this one's. */
  private readonly copy: string;

  constructor(
    file: string | undefined,
    private readonly now: () => number = Date.now,
  ) {
    const read = file ? FileSchema.safeParse(readJson(file)) : undefined;
    this.copy = read?.success ? read.data.d : randomBytes(9).toString('base64url');
    if (read?.success) {
      for (const r of readable(read.data.recs)) if (r.v !== null || r.at > now() - KEEP_REMOVED_MS) this.put(r);
      for (const [k, list] of Object.entries(read.data.older)) if (this.recs.has(k)) this.lost.set(k, readable(list));
    }
    this.file = file ? new JsonFile(file, () => ({ v: 1, d: this.copy, recs: [...this.recs.values()], older: Object.fromEntries(this.lost) })) : undefined;
  }

  /** Written now, before it goes away. */
  flush(): void {
    this.file?.flush();
  }

  get(key: string): Rec | undefined {
    const r = this.recs.get(key);
    return r && r.v !== null ? r : undefined;
  }

  /** What is there, by key. */
  list(prefix = ''): Rec[] {
    return [...this.recs.values()].filter((r) => r.v !== null && r.k.startsWith(prefix) && (prefix.startsWith(OWN_PREFIX) || !r.k.startsWith(OWN_PREFIX))).sort((a, b) => (a.k < b.k ? -1 : 1));
  }

  older(key: string): readonly Rec[] {
    return this.lost.get(key) ?? [];
  }

  /** Set a key here (null: remove it) → the write. `base`: only while it is still that version ('' : only when it isn't there). */
  set(key: string, value: unknown, who: { readonly id: string; readonly name: string }, base?: string): Rec {
    const was = this.recs.get(key);
    const now = was && was.v !== null ? versionOf(was) : '';
    if (base !== undefined && base !== now) throw new Error(`“${key}” changed meanwhile${was?.n ? ` (${was.n})` : ''}. Read it again.`);
    const v = z.json().parse(value ?? null);
    const next: Rec = { k: key, v, l: this.clock + 1, a: who.id, n: who.name.slice(0, 80), at: this.now(), d: this.copy, ...(was ? { s: seenBy(was) } : {}) };
    const size = sizeOf(next);
    if (size > MAX_VALUE) throw new Error(`One value may have ${MAX_VALUE / 1024} KB. Keep big files in the project.`);
    if (!was && this.recs.size >= MAX_KEYS) throw new Error(`A plugin may share ${MAX_KEYS} keys for a project`);
    if (v !== null && this.bytes - (was ? sizeOf(was) : 0) + size > MAX_ALL) throw new Error(`A plugin may share ${MAX_ALL / 1024 / 1024} MB for a project`);
    this.put(next);
    this.changed();
    return next;
  }

  /** A write from another computer. */
  take(inc: Rec): Taken {
    if (sizeOf(inc) > MAX_VALUE) return { won: false };
    const mine = this.recs.get(inc.k);
    if (!mine) {
      if (this.recs.size >= MAX_KEYS || this.bytes + sizeOf(inc) > MAX_ALL) return { won: false };
      this.put(inc);
      this.changed();
      return { won: true };
    }
    if (versionOf(mine) === versionOf(inc)) return { won: false };
    const won = beats(inc, mine);
    const [top, under] = won ? [inc, mine] : [mine, inc];
    // Neither was made on top of the other: both were somebody's last word.
    const both = !builtOn(top, under) && canon(top.v) !== canon(under.v) && !inc.k.startsWith(OWN_PREFIX);
    const kept = both && this.keep(under);
    if (won) this.put(inc);
    else this.clock = Math.max(this.clock, inc.l);
    if (won || kept) this.changed();
    return { won, ...(kept ? { lost: under } : {}) };
  }

  /** Every key's version, for a computer that asks what it lacks. */
  versions(): Map<string, string> {
    return new Map([...this.recs.values()].map((r) => [r.k, versionOf(r)]));
  }

  /** What another copy lacks or has older. */
  missingIn(theirs: ReadonlyMap<string, string>): Rec[] {
    return [...this.recs.values()].filter((r) => {
      const v = theirs.get(r.k);
      return v === undefined || newer(r, v);
    });
  }

  /** Whether another copy has something newer, or that isn't here. */
  behind(theirs: ReadonlyMap<string, string>): boolean {
    return [...theirs].some(([k, v]) => {
      const r = this.recs.get(k);
      return !r || (versionOf(r) !== v && !newer(r, v));
    });
  }

  recsFor(keys: Iterable<string>): Rec[] {
    return [...keys].flatMap((k) => this.recs.get(k) ?? []);
  }

  /** The same for two copies that agree. */
  digest(): string {
    this.sum ??= createHash('sha256')
      .update([...this.versions()].map(([k, v]) => `${k}\u0000${v}`).sort().join('\u0001'))
      .digest('hex');
    return this.sum;
  }

  /** What was written before this computer had an id of its own is its owner's (nobody else has it yet). */
  adopt(id: string): void {
    for (const r of [...this.recs.values()]) if (r.a === '') this.put({ ...r, a: id });
  }

  private put(r: Rec): void {
    const was = this.recs.get(r.k);
    this.bytes += sizeOf(r) - (was ? sizeOf(was) : 0);
    this.recs.set(r.k, r);
    this.clock = Math.max(this.clock, r.l);
    this.sum = undefined;
  }

  /** → whether it is new among what was lost. */
  private keep(r: Rec): boolean {
    if (r.v === null) return false;
    const had = this.lost.get(r.k) ?? [];
    if (had.some((x) => versionOf(x) === versionOf(r))) return false;
    const next = [r, ...had].sort((a, b) => b.at - a.at).slice(0, KEEP_OLDER);
    // Older than all that are kept: it isn't, and nobody is told of it again.
    if (!next.includes(r)) return false;
    this.lost.set(r.k, next);
    return true;
  }

  private changed(): void {
    this.sum = undefined;
    this.file?.changed();
  }
}
