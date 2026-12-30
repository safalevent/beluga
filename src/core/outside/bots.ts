import type { ConnectorDeps } from './connector.js';
import type { Person } from './files.js';

/** What the two apps with a bot of yours (Discord, Telegram) need besides hearing messages. */
export interface BotDeps extends ConnectorDeps {
  readonly bot: Person;
  /** You there, once your code came from that account. */
  readonly owner: () => Person | undefined;
  /** You wrote to it in this server or group: from now on others there may ask too. */
  readonly ownerIn: (place: string) => void;
  /** Whether you ever wrote to it there: anyone can put a bot in a group of their own. */
  readonly known: (place: string) => boolean;
  /** A direct message that may be your code → what to say back (none: it isn't one). */
  readonly code: (from: Person, said: string) => string | undefined;
}

export interface BotMessage {
  readonly from: Person;
  readonly direct: boolean;
  /** The server or group (none: a direct message). */
  readonly place?: string;
}

/** Whether the bot listens to who wrote this, and as whom. Undefined: it says nothing at all. */
export function listensTo(deps: Pick<BotDeps, 'owner' | 'known' | 'ownerIn'>, m: BotMessage): 'owner' | 'other' | undefined {
  const owner = deps.owner();
  if (owner && m.from.id === owner.id) {
    if (m.place) deps.ownerIn(m.place);
    return 'owner';
  }
  // A stranger's direct message, or a group you were never in: a bot can be found by anyone.
  return owner && !m.direct && m.place && deps.known(m.place) ? 'other' : undefined;
}
