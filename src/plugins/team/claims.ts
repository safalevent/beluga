import { z } from 'zod';
import type { ClaimView, PluginPerson } from './model.js';
import { type Rec, type SharedStore, versionOf } from './shared-store.js';

/**
 * Claims (`beluga.team.claim`): "I do this one". A claim is a key in the shared data like any other,
 * with an end, so everyone agrees in the end on who holds it, and one whose holder went away ends by
 * itself. Two people who claim at the same moment both write; a moment later both have both, and the
 * same one wins on every computer: that is why `claim` waits before it says yes. Someone who is away
 * can't be asked: then the answer says that it isn't sure.
 */

export const CLAIM_KEYS = '~claim/';
export const isClaimKey = (key: string): boolean => key.startsWith(CLAIM_KEYS);

/** Long enough for a write to reach everyone linked, and theirs to come back. */
export const SETTLE_MS = 900;
const DEFAULT_MINUTES = 10;

const ClaimSchema = z.object({ dev: z.string().max(200), until: z.number(), note: z.string().max(200).optional() });

export interface ClaimsDeps {
  readonly now: () => number;
  /** This computer among yours. */
  readonly device: () => string;
  readonly self: () => PluginPerson;
  readonly isMe: (id: string) => boolean;
  readonly store: (plugin: string, project: string) => SharedStore;
  readonly wrote: (plugin: string, project: string, key: string, via?: string) => void;
  /** The others who use the plugin there: whether each is linked now. */
  readonly others: (plugin: string, project: string) => readonly boolean[];
  readonly settleMs?: number;
}

export class ProjectClaims {
  constructor(private readonly deps: ClaimsDeps) {}

  async claim(plugin: string, project: string, key: string, o: { readonly minutes?: number | undefined; readonly note?: string | undefined; readonly via?: string | undefined }): Promise<ClaimView> {
    const held = this.view(plugin, project, key);
    if (held && !held.mine) return held;
    const until = this.deps.now() + (o.minutes ?? DEFAULT_MINUTES) * 60_000;
    const at = CLAIM_KEYS + key;
    const mine = this.deps.store(plugin, project).set(at, { dev: this.deps.device(), until, ...(o.note ? { note: o.note } : {}) }, this.deps.self());
    this.deps.wrote(plugin, project, at, o.via);
    const others = this.deps.others(plugin, project);
    if (others.some(Boolean)) await new Promise((r) => setTimeout(r, this.deps.settleMs ?? SETTLE_MS));
    const now = this.view(plugin, project, key);
    // Released or run out meanwhile: it was this one's to say.
    if (!now) return { key, by: this.deps.self(), mine: false, until: 0 };
    return { ...now, ...(now.mine ? { sure: others.every(Boolean) && versionOf(mine) === this.version(plugin, project, at) } : {}) };
  }

  release(plugin: string, project: string, key: string, via?: string): void {
    if (!this.view(plugin, project, key)?.mine) return;
    const at = CLAIM_KEYS + key;
    this.deps.store(plugin, project).set(at, null, this.deps.self());
    this.deps.wrote(plugin, project, at, via);
  }

  list(plugin: string, project: string): ClaimView[] {
    return this.deps.store(plugin, project).list(CLAIM_KEYS).flatMap((r) => this.read(r) ?? []);
  }

  private version(plugin: string, project: string, at: string): string | undefined {
    const r = this.deps.store(plugin, project).get(at);
    return r && versionOf(r);
  }

  private view(plugin: string, project: string, key: string): ClaimView | undefined {
    const r = this.deps.store(plugin, project).get(CLAIM_KEYS + key);
    return r && this.read(r);
  }

  /** One that still holds. */
  private read(r: Rec): ClaimView | undefined {
    const c = ClaimSchema.safeParse(r.v);
    if (!c.success || c.data.until <= this.deps.now()) return undefined;
    const me = this.deps.isMe(r.a);
    return { key: r.k.slice(CLAIM_KEYS.length), by: me ? this.deps.self() : { id: r.a, name: r.n }, mine: me && c.data.dev === this.deps.device(), until: c.data.until, ...(c.data.note ? { note: c.data.note } : {}) };
  }
}
