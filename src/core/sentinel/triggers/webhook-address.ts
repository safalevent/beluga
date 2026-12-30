import path from 'node:path';
import { z } from 'zod';
import { readJson, writeJson } from '../../../net/mesh/files.js';
import { type AddressChoice, AddressChoiceSchema, type AddressWays, QUICK } from '../webhook-ways.js';
import { type FunnelDeps, type FunnelMark, HookFunnel } from './tailscale-funnel.js';
import type { HookProbe, WebhookAddresses, WebhookTunnel } from './types.js';
import { firstWords } from './types.js';

/**
 * Which address webhook whales have on this computer, kept in ~/.beluga/webhook-address.json (never
 * synced, no secret in it): your choice, what Beluga added to Tailscale, and the address each whale
 * was last connected with, so one that changed is said (docs/sentinel.md §1, webhook).
 */

/** An address is only ready once a post to it came back through here; this long is waited for that. */
const REACH_MS = 90_000;
const REACH_OWN_MS = 12_000;
const REACH_EVERY_MS = 2_000;
/** An address that stays is looked at again this often, and is lost after this many misses in a row. */
const WATCH_MS = 5 * 60_000;
const MISSES = 2;

const Known = z.object({ base: z.string(), told: z.boolean().optional() });
const Saved = z.object({
  choice: AddressChoiceSchema.catch(QUICK),
  funnel: z.object({ name: z.string(), port: z.number(), target: z.string(), was: z.string().optional(), on: z.boolean() }).optional().catch(undefined),
  known: z.record(z.string(), Known).catch({}),
});
type SavedAddress = { readonly choice: AddressChoice; readonly funnel?: FunnelMark | undefined; readonly known: Readonly<Record<string, { readonly base: string; readonly told?: boolean | undefined }>> };

export interface AddressDeps {
  /** ~/.beluga; null keeps it in memory (the demo, the tests). */
  readonly dir: string | null;
  readonly quick: WebhookTunnel;
  /** An ngrok tunnel at a domain of yours. */
  readonly ngrok: (url: string, port: number, onDied: (why: string) => void) => Promise<{ close(): void }>;
  readonly tailscale: Pick<FunnelDeps, 'ask' | 'self'>;
  /** Posts to an address as the internet sees it (public DNS): a ts.net name means the tailnet on this computer. */
  readonly postFromOutside?: (url: string) => Promise<string>;
  /** Whether this computer is on the internet at all: offline, no address is lost. */
  readonly online?: () => Promise<boolean>;
  readonly log?: (line: string) => void;
  readonly reachMs?: number;
}

export class ComputerAddresses implements WebhookAddresses {
  private saved: SavedAddress;
  private readonly file: string | undefined;
  private readonly funnel: HookFunnel;

  constructor(private readonly deps: AddressDeps) {
    this.file = deps.dir ? path.join(deps.dir, 'webhook-address.json') : undefined;
    const read = this.file ? Saved.safeParse(readJson(this.file)) : undefined;
    this.saved = read?.success ? read.data : { choice: QUICK, known: {} };
    this.funnel = new HookFunnel({
      ...deps.tailscale,
      mark: () => this.saved.funnel,
      setMark: (funnel) => this.save({ ...this.saved, funnel }),
      ...(deps.log ? { log: deps.log } : {}),
    });
    // Left from before (Beluga stopped too fast, or Tailscale didn't answer then). A whale that is on adds it again after.
    if (this.saved.funnel?.on) this.quietly(this.saved.choice.kind === 'tailscale' ? this.funnel.close() : this.funnel.leave());
  }

  choice(): AddressChoice {
    return this.saved.choice;
  }

  set(choice: AddressChoice): void {
    // Picked again, Tailscale may get another port: the way out when its old one is taken.
    this.quietly(this.funnel.leave());
    this.save({ ...this.saved, choice });
  }

  async ways(): Promise<AddressWays> {
    const { choice } = this.saved;
    return this.deps.tailscale.self().then(
      (name) => ({ choice, tailscale: { name } }),
      (err: unknown) => ({ choice, tailscale: { why: firstWords(err) } }),
    );
  }

  /** The address in use for a local port, once a post to it came back. */
  open: WebhookTunnel = async (port, onDied, reaches) => {
    const { choice } = this.saved;
    if (choice.kind === 'quick') return this.deps.quick(port, onDied, reaches);
    let stopped = false;
    const died = (why: string): void => {
      if (!stopped) onDied(why);
    };
    const outside = choice.kind === 'tailscale' ? this.deps.postFromOutside : undefined;
    const url = choice.kind === 'tailscale' ? await this.funnel.open(port) : choice.url;
    const tunnel = choice.kind === 'ngrok' ? await this.deps.ngrok(choice.url, port, died) : undefined;
    const wait = this.deps.reachMs ?? (choice.kind === 'own' ? REACH_OWN_MS : REACH_MS);
    if (!(await waitForReach(url, reaches, wait, outside))) {
      stopped = true;
      tunnel?.close();
      throw new Error(choice.kind === 'own' ? `${url} doesn’t reach this computer yet: point it at http://127.0.0.1:${port}` : `${url} doesn’t answer yet. A new name can take ten minutes`);
    }
    const watch = this.watch(url, reaches, died, outside);
    return {
      url,
      close: () => {
        stopped = true;
        watch();
        tunnel?.close();
      },
    };
  };

  rest(): void {
    if (this.saved.funnel?.on || this.saved.choice.kind === 'tailscale') this.quietly(this.funnel.close());
  }

  connected(id: string, base: string): void {
    const was = this.saved.known[id];
    if (was?.base === base && !was.told) return;
    this.save({ ...this.saved, known: { ...this.saved.known, [id]: { base } } });
  }

  moved(id: string, base: string): 'new' | 'told' | undefined {
    const was = this.saved.known[id];
    return !was || was.base === base ? undefined : was.told ? 'told' : 'new';
  }

  told(id: string): void {
    const was = this.saved.known[id];
    if (was) this.save({ ...this.saved, known: { ...this.saved.known, [id]: { ...was, told: true } } });
  }

  forget(id: string): void {
    if (!(id in this.saved.known)) return;
    const { [id]: _gone, ...known } = this.saved.known;
    this.save({ ...this.saved, known });
  }

  private watch(url: string, reaches: HookProbe, died: (why: string) => void, outside?: (url: string) => Promise<string>): () => void {
    let missed = 0;
    const look = async (): Promise<void> => {
      if (await reaches(url, outside)) return void (missed = 0);
      if (this.deps.online && !(await this.deps.online())) return;
      if (++missed >= MISSES) died(`${url} doesn’t reach this computer any more`);
    };
    const timer = setInterval(() => void look().catch(() => undefined), WATCH_MS);
    timer.unref?.();
    return () => clearInterval(timer);
  }

  private save(next: SavedAddress): void {
    this.saved = next;
    if (!this.file) return;
    try {
      writeJson(this.file, next);
    } catch (err) {
      this.deps.log?.(`sentinel: the webhook address wasn’t kept: ${firstWords(err)}`);
    }
  }

  private quietly(work: Promise<unknown>): void {
    work.catch((err: unknown) => this.deps.log?.(`sentinel: the webhook address: ${firstWords(err)}`));
  }
}

/** Ask until a post to this address comes back through the hook server, or the time is over. */
export async function waitForReach(url: string, reaches: HookProbe, ms: number, outside?: (url: string) => Promise<string>): Promise<boolean> {
  const end = Date.now() + ms;
  for (;;) {
    if (await reaches(url, outside)) return true;
    if (Date.now() + REACH_EVERY_MS > end) return false;
    await new Promise((r) => setTimeout(r, REACH_EVERY_MS));
  }
}
