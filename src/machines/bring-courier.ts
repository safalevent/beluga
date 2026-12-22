import { randomUUID } from 'node:crypto';
import { mkdtemp, open, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { rootCommit, sentIdOf } from '../core/sent-projects.js';
import { BringNext, type BringOffer } from '../shared/bring.js';
import { UPLOAD_PIECE } from '../shared/uploads.js';
import { git } from '../workspaces/git.js';
import { type PackedLocal, SecretsInCommits, TooBig, packLocal } from './bring-pack.js';

/**
 * The sender's side of a project a factory can't clone, or of what origin lacks of one it can. A message that tags a project carries an
 * offer (a random id, good once); this computer then asks the factory whether it needs that project,
 * and sends it only if so. The factory can answer about an id it was given and nothing else: it
 * never names a path or a project, and an id this computer didn't make for that message sends nothing.
 */

/** How long an offer is asked about, and how long a link may be gone before it's given up. */
const OFFER_MS = 60 * 60_000;
const LOST_MS = 2 * 60_000;
const BACKOFF_MS = [500, 1_000, 2_000, 5_000, 10_000] as const;
/** Pieces in a row that may get nowhere (sent again after a lost answer). */
const MAX_STILL = 5;
/** While it packs, the factory hears that this computer is still there. */
const BEAT_MS = 10_000;

export interface CourierDeps {
  /** One call on a factory, over any link to it. */
  readonly call: (machine: string, method: string, args: readonly unknown[]) => Promise<unknown>;
  readonly log?: (line: string) => void;
  readonly backoffMs?: readonly number[];
  readonly lostMs?: number;
  readonly pack?: typeof packLocal;
}

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).split('\n')[0]!.slice(0, 300);

export class BringCourier {
  /** Offers made and not yet sent with a message. */
  private readonly made = new Map<string, { readonly root: string; readonly at: number }>();

  constructor(private readonly deps: CourierDeps) {}

  /** An offer to send the project at `root`, for one message; or why it can't be sent from here. */
  async offer(root: string, plastic = false): Promise<{ readonly offer: BringOffer } | { readonly cannot: 'empty' | 'plastic' | 'shallow' } | undefined> {
    if (plastic) return { cannot: 'plastic' };
    const tip = (await git(root, ['rev-parse', '--verify', '--quiet', 'HEAD^{commit}'], 5_000).catch(() => '')).trim();
    if (!tip) return { cannot: 'empty' };
    if ((await git(root, ['rev-parse', '--is-shallow-repository'], 5_000)).trim() === 'true') return { cannot: 'shallow' };
    const first = await rootCommit(root);
    if (!first || !/^[0-9a-f]{40}$/.test(first)) return undefined;
    const now = Date.now();
    for (const [id, o] of this.made) if (now - o.at > OFFER_MS) this.made.delete(id);
    const id = randomUUID();
    this.made.set(id, { root, at: now });
    return { offer: { id, project: sentIdOf(root, first), tip } };
  }

  /** The message with these offers went to `machine`: from now on only that factory is asked, and each offer once. */
  follow(machine: string, ids: readonly string[]): void {
    for (const id of ids) {
      const o = this.made.get(id);
      if (!o) continue;
      this.made.delete(id);
      void this.see(machine, id, o.root).catch((err: unknown) => this.deps.log?.(`bring: couldn't send a project: ${words(err)}`));
    }
  }

  /** Ask until the factory has what it needs, or wants nothing of it. */
  private async see(machine: string, id: string, root: string): Promise<void> {
    const until = Date.now() + OFFER_MS;
    while (Date.now() < until) {
      const asked = Date.now();
      const next = await this.ask(machine, 'machines.bring.next', [id]);
      if (!next || next.state === 'unknown' || next.state === 'over') return;
      if (next.state === 'wanted') return this.send(machine, id, root, next);
      // The factory holds the answer back while there's nothing to say; one that doesn't isn't asked in a rush.
      if (Date.now() - asked < 1_000) await new Promise((r) => setTimeout(r, 1_000));
    }
  }

  private async send(machine: string, id: string, root: string, first: BringNext): Promise<void> {
    const out = await mkdtemp(path.join(os.tmpdir(), 'beluga-bring-'));
    const beat = setInterval(() => void this.deps.call(machine, 'machines.bring.next', [id]).catch(() => undefined), BEAT_MS);
    beat.unref();
    try {
      let packed: PackedLocal;
      try {
        packed = await (this.deps.pack ?? packLocal)(root, out, first.have ?? [], undefined, first.only);
      } catch (err) {
        // Its words stay here: they may hold paths and file names.
        this.deps.log?.(`bring: couldn't pack a project: ${words(err)}`);
        await this.ask(machine, 'machines.bring.put', [id, err instanceof TooBig ? { cannot: 'too-big', size: err.size } : { cannot: err instanceof SecretsInCommits ? 'secrets' : 'failed' }]);
        return;
      } finally {
        clearInterval(beat);
      }
      const file = packed.file ? await open(packed.file, 'r') : undefined;
      try {
        let off = 0;
        let still = 0;
        for (;;) {
          const bytes = Buffer.alloc(Math.min(UPLOAD_PIECE, packed.size - off));
          if (bytes.length) await file!.read(bytes, 0, bytes.length, off);
          const next = await this.ask(machine, 'machines.bring.put', [id, { off, size: packed.size, b64: bytes.toString('base64'), ...(off === 0 ? { about: packed.about } : {}) }]);
          // Not wanted any more (Stop, or it's all there). A piece sent twice is answered with where it got to.
          if (next?.state !== 'wanted') return;
          const to = Math.min(next.off ?? 0, packed.size);
          // It never gets further: that factory isn't taking it.
          still = to > off ? 0 : still + 1;
          if (still > MAX_STILL) return;
          off = to;
        }
      } finally {
        await file?.close();
      }
    } finally {
      clearInterval(beat);
      await rm(out, { recursive: true, force: true });
    }
  }

  /** One call, tried again while the link is gone for a moment. → undefined: the factory can't be reached, or doesn't know this. */
  private async ask(machine: string, method: string, args: readonly unknown[]): Promise<BringNext | undefined> {
    const waits = this.deps.backoffMs ?? BACKOFF_MS;
    const lost = Date.now() + (this.deps.lostMs ?? LOST_MS);
    for (let n = 0; ; n++) {
      try {
        return BringNext.parse(await this.deps.call(machine, method, args));
      } catch (err) {
        if (Date.now() > lost) {
          this.deps.log?.(`bring: ${method} gave up: ${words(err)}`);
          return undefined;
        }
        await new Promise((r) => setTimeout(r, waits[Math.min(n, waits.length - 1)]));
      }
    }
  }
}
