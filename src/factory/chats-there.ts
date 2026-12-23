import { deviceId } from '../companion/devices.js';
import { type FactoryChats, FactoryChatError, type FactoryPlace } from '../core/chat-links/factories.js';
import { machinesOf } from '../machines/registry.js';
import { NOT_HERE, NOT_YOURS } from './access.js';
import { MEMBER_REFUSED } from './member-coverage.js';
import { FactorySaidNo, NOT_A_MEMBER } from './member-link.js';

/**
 * The factories you're in, for your own agent's chat tools (core/chat-links/factories.ts): each call
 * goes as you, over the one link this computer keeps to that factory, and the factory decides.
 */

/** A list or a search doesn't keep an agent waiting for a factory that hangs. */
const CALL_MS = 10_000;

/** What a factory says in words of its own → the code an agent reads. */
const SAID: ReadonlyMap<string, string> = new Map([
  [NOT_HERE, 'not_found'],
  [NOT_YOURS, 'view_only'],
  [MEMBER_REFUSED, 'factory_older'],
  [NOT_A_MEMBER, 'not_a_member'],
]);

export function factoryChatsThere(session: object): FactoryChats {
  return {
    places: () => {
      const machines = machinesOf(session);
      if (!machines) return [];
      const views = new Map(machines.factoryViewList().map((v) => [v.id, v]));
      return machines.factories().map((r): FactoryPlace => {
        const view = views.get(r.cert.device);
        return { id: r.cert.device, owner: r.cert.owner, name: r.name, state: !view?.online ? 'offline' : view.chats ? 'online' : 'older' };
      });
    },
    call: async (place, method, args, answer, timeoutMs = CALL_MS) => {
      const machines = machinesOf(session);
      if (!machines) throw new FactoryChatError('offline', place);
      let value: unknown;
      try {
        value = await machines.callFactory(deviceId({ device: place.id }), method, [place.id, ...args], timeoutMs);
      } catch (err) {
        const text = err instanceof Error ? err.message : String(err);
        const code = /^Unknown method/.test(text) ? 'factory_older' : SAID.get(text);
        if (code) throw new FactoryChatError(code, place);
        // The page's position is the caller's to put right.
        if (text.startsWith('bad_position:')) throw new Error(text);
        if (err instanceof FactorySaidNo) throw new FactoryChatError('refused', place, undefined, { said: text });
        throw new FactoryChatError('no_answer', place, undefined, { unanswered: text });
      }
      const read = answer.safeParse(value);
      // A send that got an answer nobody can read may have gone.
      if (!read.success) throw method === 'factory.chats.send' ? new FactoryChatError('no_answer', place, undefined, { unanswered: 'its answer could not be read' }) : new FactoryChatError('unreadable', place);
      return read.data as never;
    },
  };
}
