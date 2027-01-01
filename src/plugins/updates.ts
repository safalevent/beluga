import { z } from 'zod';
import { cloneState, fetchClone, manifestAt, plainClone } from './clone.js';
import { type Manifest, abilitiesOf } from './manifest.js';
import type { PluginUpdates } from './model.js';

/**
 * New versions of your plugins (docs/plugins.md, "Updates"): a plugin whose folder is a Git clone
 * follows its branch online while its switch is on. A new version that wants to do more waits for your
 * yes, one that would interrupt something waits for that, and one that doesn't start is taken back
 * (plugins.ts, goBack). What git may do to the folder is in clone.ts.
 */

/** What is kept about a plugin's updates (plugins.json). */
export const UpdatesKept = z.object({
  /** Your switch. Unset: you never chose. */
  auto: z.boolean().optional(),
  /** The last one installed. `ran`: a program of it started, so a later failure is not the new version's. */
  last: z.object({ from: z.string(), to: z.string(), at: z.number(), ran: z.boolean().optional() }).optional(),
  /** One that didn't start: not tried again, and why is shown until a newer one comes. */
  refused: z.object({ commit: z.string(), text: z.string() }).optional(),
});
export type UpdatesKept = z.infer<typeof UpdatesKept>;

/** How often a new version is looked for, and one that waits is tried again. */
const LOOK_MS = 2 * 60_000;
/** The first look, once Beluga has settled. */
const FIRST_MS = 20_000;
/** After the place online wanted a sign-in, it is left alone this long. */
const SIGN_IN_MS = 60 * 60_000;

/** A plugin to look after: on, a clone, its switch on. */
export interface Followed {
  readonly dir: string;
  readonly version?: string;
  readonly allowed: readonly string[];
  /** It may run programs as you anyway, so git may too in its folder. */
  readonly full: boolean;
  readonly refused?: UpdatesKept['refused'];
}

export interface UpdaterDeps {
  readonly ids: () => readonly string[];
  readonly plugin: (id: string) => Followed | undefined;
  /** Why it can't be interrupted now. */
  readonly busy: (id: string) => Promise<string | undefined>;
  /** Stop it, move its folder and start it again. */
  readonly install: (id: string, from: string, to: string) => Promise<void>;
  /** A version that didn't start is behind it now (you pulled, or it is on another branch). */
  readonly forget: (id: string) => void;
  readonly changed: () => void;
  /** A new version waits for your yes: said once. */
  readonly asks: (id: string) => void;
  readonly now: () => number;
}

/** What the last look found; the switch is the plugin's own (plugins.ts). */
type Found = Omit<PluginUpdates, 'on'> & { readonly state: NonNullable<PluginUpdates['state']> };

export class PluginUpdater {
  private readonly found = new Map<string, Found>();
  private readonly going = new Map<string, Promise<void>>();
  /** The place online wanted a sign-in: what it said, and when to ask again. */
  private readonly later = new Map<string, { readonly until: number; readonly text: string }>();
  private readonly told = new Set<string>();
  private timers: readonly NodeJS.Timeout[] = [];
  private passing = false;

  constructor(private readonly deps: UpdaterDeps) {}

  start(): void {
    this.timers = [setTimeout(() => void this.pass(), FIRST_MS).unref(), setInterval(() => void this.pass(), LOOK_MS).unref()];
  }

  stop(): void {
    for (const t of this.timers) clearTimeout(t);
  }

  of(id: string): Found | undefined {
    return this.found.get(id);
  }

  /** Look for a new version of one, and install it when nothing is in the way. */
  look(id: string): Promise<void> {
    // After one that is on its way: it may have read what you just changed.
    const next = (this.going.get(id) ?? Promise.resolve())
      .then(() => this.once(id))
      .catch((err: unknown) => this.say(id, { state: 'left', text: err instanceof Error ? err.message : String(err) }))
      .finally(() => {
        if (this.going.get(id) === next) this.going.delete(id);
      });
    this.going.set(id, next);
    return next;
  }

  /** You chose: what was found no longer counts, and online is asked at once, also after a sign-in was missing. */
  again(id: string): Promise<void> {
    this.later.delete(id);
    this.found.delete(id);
    return this.look(id);
  }

  private async pass(): Promise<void> {
    if (this.passing) return;
    this.passing = true;
    for (const id of this.deps.ids()) await this.look(id);
    this.passing = false;
  }

  private async once(id: string): Promise<void> {
    const p = this.deps.plugin(id);
    if (!p) return this.say(id);
    if (!p.full && !(await plainClone(p.dir))) return this.say(id, { state: 'left', text: 'Git in its folder is set up to run commands, so Beluga leaves it alone.' });
    const wait = this.later.get(id);
    const trouble = wait && this.deps.now() < wait.until ? wait : await fetchClone(p.dir);
    if (trouble && 'signIn' in trouble && trouble.signIn) this.later.set(id, { until: this.deps.now() + SIGN_IN_MS, text: trouble.text });
    const now = await cloneState(p.dir);
    if ('left' in now) return this.say(id, { state: 'left', text: now.left });
    if (!now.next) {
      if (p.refused) this.deps.forget(id);
      return this.say(id, trouble ? { state: 'left', text: trouble.text } : undefined);
    }
    if (now.next === p.refused?.commit) return this.say(id);
    const read = await manifestAt(p.dir, now.next);
    if (!read.ok) return this.say(id, { state: 'failed', text: `The new version can’t be used: ${read.problems[0]}` });
    if (read.manifest.id !== id) return this.say(id, { state: 'failed', text: `The new version has another id (${read.manifest.id}), so it is another plugin.` });
    const name = read.manifest.version === p.version ? 'A new version' : `Version ${read.manifest.version}`;
    if (abilitiesOf(read.manifest).some((a) => !p.allowed.includes(a))) {
      this.say(id, { state: 'asks', text: `${name} wants to do more. It waits for your yes.`, next: read.manifest });
      if (!this.told.has(now.next)) this.deps.asks(id);
      this.told.add(now.next);
      return;
    }
    const why = await this.deps.busy(id);
    if (why) return this.say(id, { state: 'waits', text: `${name} waits: ${why}` });
    await this.deps.install(id, now.at, now.next);
    this.say(id);
  }

  /** What a yes would be to, when a new version waits for one. */
  waiting(id: string): Manifest | undefined {
    return this.found.get(id)?.next;
  }

  private say(id: string, next?: Found): void {
    const was = this.found.get(id);
    if (next) this.found.set(id, next);
    else this.found.delete(id);
    if (JSON.stringify(was) !== JSON.stringify(next)) this.deps.changed();
  }
}
