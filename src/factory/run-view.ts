import type { RunView } from '../core/chat-links/run-view.js';
import { PRIVATE_TITLE } from '../core/chat-links/private-title.js';
import { NOBODY, runAsAsker } from '../core/client-context.js';
import type { DomainState, Store } from '../core/store.js';
import { isAssistant } from '../shared/assistant.js';
import { maySee } from '../shared/factory.js';
import { FACTORY_OWNER, stateForMember } from './access.js';
import { type MemberPolicy, memberPolicyOf } from './host.js';
import { veilOf } from './private-items.js';

/**
 * A run's view of a factory (core/chat-links/run-view.ts): the state its member's app is sent, and the
 * rule that app's calls pass. No rule of its own here. A run that works for no one member sees what is
 * not Private, and its own chat.
 */

const NO_MEMBER = 'On a factory, only a turn that one member started can do that.';
const WS = 'ws:';

export function runViewOf(session: { readonly store: Pick<Store, 'getState'> }, here: string, acts: () => string | undefined): RunView | undefined {
  if (!memberPolicyOf(session)) return undefined;
  // Read again at each use: a member can leave while the run works.
  const rules = (): MemberPolicy => memberPolicyOf(session)!;
  const whole = (): DomainState => session.store.getState();
  const member = (): string | undefined => {
    const who = acts();
    return who !== undefined && rules().isMember(who) ? who : undefined;
  };
  const hidden = (): ReadonlySet<string> => {
    const out = new Set(rules().hidden(member() ?? NOBODY.id));
    // Its own chat, and what is one with it: the run has that conversation already.
    const all = whole().projects.flatMap((p) => p.workspaces);
    const own = all.find((w) => `${WS}${w.id}` === here);
    if (own) for (const w of all) if (w.id === own.id || w.id === own.chat || w.chat === (own.chat ?? own.id)) out.delete(w.id);
    return out;
  };
  /** The run's own chat, or one that it started (a thread under it). */
  const under = (id: string): boolean => {
    const all = whole().projects.flatMap((p) => p.workspaces);
    const seen = new Set<string>();
    for (let at: string | undefined = id; at !== undefined && !seen.has(at); at = all.find((w) => w.id === at)?.thread?.parent.replace(/^ws:/, '')) {
      if (`${WS}${at}` === here) return true;
      seen.add(at);
    }
    return false;
  };
  const sees = (channel: string): boolean => {
    if (channel === here) return true;
    // Your Mac's chats and the Sentinel chats have no owner to ask about: the factory's own user has them, from one of theirs.
    if (!channel.startsWith(WS)) return member() === undefined && isAssistant(here) && isAssistant(channel);
    return !hidden().has(channel.slice(WS.length));
  };
  return {
    state: () => stateForMember(whole(), hidden()),
    clean: (value) => veilOf(whole(), hidden()).cleanOnce(value),
    sees,
    refuses: (method, id) => {
      const who = member();
      if (who !== undefined) return rules().refuses(who, method, [id]);
      const item = rules().owned?.(id);
      // Nobody's word: a message where everyone may write, and the factory's own work on itself and on what it started.
      if (method === 'session.submit' && item?.access === 'open') return undefined;
      return item?.owner === FACTORY_OWNER && under(id) ? undefined : NO_MEMBER;
    },
    asMember: (work) => runAsAsker({ ...NOBODY, id: member() ?? NOBODY.id }, work),
    titleIn: (channel, shownIn, title) => (readersSee(rules(), channel, shownIn) ? title : PRIVATE_TITLE),
  };
}

/** Whether everyone who may read `shownIn` may see the chat `channel` too. */
function readersSee(rules: MemberPolicy, channel: string, shownIn: string): boolean {
  if (channel === shownIn) return true;
  const [chat, place] = [channel, shownIn].map((c) => (c.startsWith(WS) ? rules.owned?.(c.slice(WS.length)) : undefined));
  if (!chat || !place) return false;
  if (chat.access !== 'private') return true;
  if (place.access !== 'private') return false;
  const [chatId, placeId] = [channel, shownIn].map((c) => c.slice(WS.length)) as [string, string];
  const admins = rules.admins().filter((a) => !rules.hidden(a).has(placeId));
  return [place.owner, ...place.letIn].every((p) => maySee(chat, p) || rules.admins().includes(p)) && admins.every((a) => !rules.hidden(a).has(chatId));
}
