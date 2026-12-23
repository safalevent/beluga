import { mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { type FactoryAgent, ItemPick, type RunsWith } from '../shared/factory.js';
import type { PickChange } from './host.js';
import { agentOf } from './unattended.js';

/**
 * Each member's own model and account in a chat on a factory (BLG-1766). A conversation has one
 * workspace record, which says what its next run uses. Several members may write in it, so the record
 * holds the pick of the member whose turn it is (`by`), and everyone else's waits here. As a member's
 * turn starts their pick goes on the record and the one it held is put away: a member's message never
 * runs on another's account, and a pick never changes another's.
 */

const Turn = z.object({
  /** Whose turn it is, or was last. Unset: its owner's. */
  by: z.string().max(200).optional(),
  picks: z.record(z.string().max(200), ItemPick).catch({}),
});
type Turn = z.infer<typeof Turn>;
const TurnsFile = z.object({ v: z.literal(1), items: z.record(z.string().max(200), Turn) });

export class TurnPicks {
  private items: Readonly<Record<string, Turn>>;

  constructor(private readonly file: string) {
    this.items = this.read();
  }

  /** Whose pick the record of `id` holds now. */
  by(id: string, owner: string): string {
    return this.items[id]?.by ?? owner;
  }

  /** A member's pick that waits here (undefined: none, or it is on the record). */
  waiting(id: string, member: string): ItemPick | undefined {
    return this.items[id]?.picks[member];
  }

  /** A member changed their pick while it's another's turn. */
  keep(id: string, member: string, pick: ItemPick): void {
    const was = this.items[id] ?? { picks: {} };
    this.set(id, { ...was, picks: { ...was.picks, [member]: pick } });
  }

  /** The turn goes from `from`, whose pick was `left`, to `to`: whose waiting pick comes off here. */
  hand(id: string, from: string, left: ItemPick, to: string): void {
    const { [to]: _taken, ...rest } = this.items[id]?.picks ?? {};
    this.set(id, { by: to, picks: { ...rest, [from]: left } });
  }

  /** The chats whose turn is this member's. */
  heldBy(member: string): string[] {
    return Object.entries(this.items).flatMap(([id, t]) => (t.by === member ? [id] : []));
  }

  /** A member who left. */
  forget(member: string): void {
    this.items = Object.fromEntries(
      Object.entries(this.items).map(([id, t]) => {
        const { [member]: _theirs, ...picks } = t.picks;
        return [id, { ...t, picks }];
      }),
    );
    this.save();
  }

  private set(id: string, turn: Turn): void {
    this.items = { ...this.items, [id]: turn };
    this.save();
  }

  private read(): Readonly<Record<string, Turn>> {
    try {
      const parsed = TurnsFile.safeParse(JSON.parse(readFileSync(this.file, 'utf8')));
      return parsed.success ? parsed.data.items : {};
    } catch {
      return {};
    }
  }

  private save(): void {
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    const tmp = `${this.file}.tmp`;
    writeFileSync(tmp, `${JSON.stringify({ v: 1, items: this.items })}\n`, { mode: 0o600 });
    renameSync(tmp, this.file);
  }
}

const LABEL: Readonly<Record<FactoryAgent, string>> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };

/** The runtime a pick's agent is (none said: Claude, as everywhere). */
const runtimeOf = (pick: ItemPick): string => pick.agent?.runtime ?? 'claude';

/**
 * What a member's first turn in someone else's chat runs with: the factory's own account or model
 * when the chat runs on one (nobody's own). Else their own sign-in, with the chat's agent and model
 * when they have that agent; else their default there. Never the other member's sign-in.
 */
export function firstPick(chat: ItemPick, signedIn: readonly FactoryAgent[], fallback: RunsWith | undefined): ItemPick {
  if (chat.runsWith && chat.runsWith.kind !== 'mine') return chat;
  const runtime = chat.runsWith ? agentOf(chat.runsWith) : (runtimeOf(chat) as FactoryAgent);
  if (signedIn.includes(runtime)) return { ...chat, runsWith: { kind: 'mine', agent: runtime } };
  return fallback ? withRunsWith(chat, fallback) : { runsWith: { kind: 'mine', agent: runtime } };
}

/** A pick with another account: the same agent keeps its model; another agent starts on its own default. */
export function withRunsWith(pick: ItemPick, runsWith: RunsWith): ItemPick {
  const agent = agentOf(runsWith);
  if (runtimeOf(pick) === agent) return { ...pick, runsWith };
  return { runsWith, agent: { runtime: agent, label: LABEL[agent] } };
}

/** A pick with its model, effort or agent changed. Another agent starts on its own model and effort; no agent said: the default one. */
export function changedPick(pick: ItemPick, change: PickChange): ItemPick {
  if ('effort' in change) return { ...pick, effort: change.effort === 'auto' ? null : change.effort };
  const { model: _model, ...rest } = pick;
  if ('model' in change) return { ...rest, ...(change.model ? { model: change.model } : {}) };
  const { agent } = change;
  return { ...(pick.runsWith ? { runsWith: pick.runsWith } : {}), ...(agent ? { agent, ...(agent.model ? { model: agent.model } : {}) } : {}) };
}
