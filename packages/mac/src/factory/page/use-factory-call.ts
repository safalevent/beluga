import { useCallback } from 'react';
import type { Method } from '@beluga/ipc/api.js';
import { toast, useBeluga } from '../../lib/beluga.js';
import { currentFactories, refreshFactories, runFactoryAction } from '../join/factories.js';
import { changeOf } from '../item/optimistic.js';
import { meOn } from '@beluga/shared/factory.js';
import { sayFactory } from './said.js';
import type { FactoryView } from '@beluga/shared/factory.js';

type FactoryMethod = Extract<Method, `factory.${string}`>;

/**
 * A factory action from the page (BLG-1528): through the one helper (BLG-1676, item/optimistic.ts),
 * so what it changes shows at once, pending, and is taken back with the factory's reason when it
 * refuses. `said`: a toast for when it worked. Answers the result, or undefined when it failed.
 */
export function useFactoryCall(): (method: FactoryMethod, args: readonly unknown[], said?: string) => Promise<unknown> {
  const { home: client } = useBeluga();
  return useCallback(
    async (method, args, said) => {
      const fid = String(args[0]);
      const factory = currentFactories().find((f) => f.id === fid);
      const answer = await runFactoryAction(client, fid, changeOf(method, args, factory ? meOn(factory) : undefined), async () => {
        const v = await client.call(method, ...(args as []));
        // A Beluga that is the factory itself has no link to push on: read its list here.
        await refreshFactories(client);
        // A call that answers nothing still worked.
        return v ?? true;
      });
      // What worked is said where it was done (BLG-1672); a refusal is the window's error line (BLG-1687).
      if (answer !== undefined && said) {
        toast(client, said, 'success');
        sayFactory(fid, said, 'success');
      }
      return answer;
    },
    [client],
  );
}

/** Your peer id in a factory. */
export function useYouIn(view: FactoryView): string | undefined {
  return meOn(view);
}

/** A member's name by peer id ("Someone" once they left). */
export const nameIn = (view: Pick<FactoryView, 'members'>, peerId: string): string => view.members.find((m) => m.peerId === peerId)?.name ?? 'Someone';
