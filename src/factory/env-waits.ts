import { z } from 'zod';
import { type EnvOffer, MAX_ENV_SEND_FILES } from '../shared/env-send.js';
import { refusedEnvPath } from '../machines/env-send.js';
import type { Workspace } from '../workspaces/types.js';

/**
 * A member's .env files, before their work starts on this factory. Whoever made the worktree (their
 * app, a board task, their agent with work_in_project), its first run waits here while its owner's
 * app is asked what the worktree lacks; that computer decides, asks its person with names only and
 * sends (machines/env-send.ts). A no, no answer in time or a computer that's off never stops the
 * work: it starts, and its agent hears which files are missing. Names only here, never a value.
 */

/** The app looks at its projects and the worktree's files. */
const LOOK_MS = 20_000;
/** Then its person has this long to answer before the work starts without. */
const WAIT_MS = 120_000;

const names = z.array(z.string().max(400)).max(MAX_ENV_SEND_FILES * 4).transform((all) => all.filter((f) => !refusedEnvPath(f)));
const Offer = z.object({ state: z.enum(['none', 'asked', 'done']), sent: names, missing: names });

type Worktree = Pick<Workspace, 'id' | 'kind' | 'chat' | 'archived' | 'external' | 'pending' | 'plasticTask'>;

export interface EnvWaitsDeps {
  /** The factory's name. */
  readonly name: () => string;
  readonly worktrees: () => readonly Worktree[];
  /** The member whose work a worktree is. */
  readonly ownerOf: (workspaceId: string) => string | undefined;
  /** Their apps linked now that can be asked. */
  readonly apps: (peer: string) => readonly string[];
  readonly ask: (app: string, workspaceId: string, wait: boolean, timeoutMs: number) => Promise<unknown>;
  readonly waitMs?: number;
}

/** File names as an agent reads them: a name is never a sentence to it. */
const listed = (files: readonly string[]): string => files.map((f) => f.replace(/[^\p{L}\p{N}_./@+-]/gu, '?')).join(', ');

export class EnvWaits {
  private readonly open = new Map<string, Promise<void>>();
  /** Asked once: answered, or not in time. A worktree whose owner was away is looked at again on its next run. */
  private readonly done = new Set<string>();
  private readonly away = new Set<string>();
  /** What the next run in a worktree is told. */
  private readonly notes = new Map<string, string>();

  constructor(private readonly deps: EnvWaitsDeps) {}

  /** See to a worktree's files → while that goes on, its end; undefined: nothing to wait for. */
  look(ws: Worktree): Promise<void> | undefined {
    if (this.done.has(ws.id)) return undefined;
    const now = this.open.get(ws.id);
    if (now) return now;
    // A Plastic task: its next check-in could take a file Plastic doesn't ignore.
    if (ws.kind !== 'worktree' || ws.archived || ws.external || ws.pending || ws.plasticTask) return undefined;
    const owner = this.deps.ownerOf(ws.id);
    if (!owner) return undefined;
    const apps = this.deps.apps(owner);
    if (!apps.length) {
      if (!this.away.has(ws.id)) this.notes.set(ws.id, `The user’s computer isn’t connected, so Beluga couldn’t ask it for this project’s .env files. If the work needs one that isn’t here, tell the user which: Beluga asks again on the next message once their Beluga has ${this.deps.name()} open.`);
      this.away.add(ws.id);
      return undefined;
    }
    const job = this.see(ws.id, apps).finally(() => {
      this.open.delete(ws.id);
      this.done.add(ws.id);
    });
    this.open.set(ws.id, job);
    return job;
  }

  /** Why a conversation's next run waits (the queue asks before each: queue.ts gateOf); undefined: it doesn't. */
  why(channel: string): string | undefined {
    const waits = this.of(channel).filter((w) => this.look(w));
    return waits.length ? 'Waiting: its owner’s Beluga is asking to send this project’s .env files' : undefined;
  }

  /** What a conversation's run is told about its .env files, once. */
  note(channel: string): string | undefined {
    const said = this.of(channel).flatMap((w) => {
      const note = this.notes.get(w.id);
      this.notes.delete(w.id);
      return note ? [note] : [];
    });
    return said.length ? `[Beluga: ${said.join(' ')}]` : undefined;
  }

  /** The worktrees a conversation works in: its own, or its chat's. */
  private of(channel: string): Worktree[] {
    if (!channel.startsWith('ws:')) return [];
    const id = channel.slice(3);
    return this.deps.worktrees().filter((w) => w.id === id || w.chat === id);
  }

  private async see(id: string, apps: readonly string[]): Promise<void> {
    for (const app of apps) {
      const first = await this.asked(app, id, false, LOOK_MS);
      // That computer doesn't have the project, or didn't say: another of theirs may.
      if (!first || first.state === 'none') continue;
      const end = first.state === 'asked' ? await this.asked(app, id, true, this.deps.waitMs ?? WAIT_MS) : first;
      const { sent, missing } = end?.state === 'done' ? end : { sent: [], missing: first.missing };
      const has = sent.length ? `The user’s computer sent this worktree’s ${listed(sent)}. Never show a value from them or commit them; a variable the factory’s admin set wins over the same name in them.` : '';
      const lacks = missing.length ? `Missing here: ${listed(missing)}. ${end?.state === 'done' ? 'They weren’t sent.' : 'The user hasn’t answered yet if they may be sent; they can still come.'} Go on with what works without them, and tell the user if you need one. Never make up its values.` : '';
      this.notes.set(id, [has, lacks].filter(Boolean).join(' '));
      return;
    }
  }

  private async asked(app: string, id: string, wait: boolean, ms: number): Promise<EnvOffer | undefined> {
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<undefined>((resolve) => (timer = setTimeout(() => resolve(undefined), ms)));
    try {
      const said = Offer.safeParse(await Promise.race([this.deps.ask(app, id, wait, ms), late]));
      return said.success ? said.data : undefined;
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }
}
