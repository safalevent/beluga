import { botChannel } from '@beluga/core/sentinel/bot.js';
import type { Bot } from '@beluga/core/sentinel/model.js';
import { useRunsWithHere } from '../../factory/item/use-factory-item.js';
import { useApi } from '../../lib/beluga.js';
import { sendToComputer, useStartDeps } from '../../machines/start-there.js';
import { describedName } from '../sentinel-model.js';
import { useSentinelActions } from '../use-sentinel.js';

export interface MakeOne {
  readonly words: string;
  readonly projectId?: string | undefined;
  /** Who you met on the page: it keeps its name and look. */
  readonly bot?: Bot | undefined;
}

/**
 * A new sentinel from your words: it is there at once, asleep, and you're in its chat, where it sets
 * itself up. Where work goes to another computer or a factory of yours, it is made there.
 */
export function useMakeOne(): (one: MakeOne) => Promise<boolean> {
  const a = useSentinelActions();
  const api = useApi();
  const deps = useStartDeps();
  const runsWithHere = useRunsWithHere();
  return async ({ words, projectId, bot }) => {
    const text = words.trim();
    if (!text) return false;
    const draft = { name: describedName(text), trigger: { kind: 'manual' }, steps: [], ...(bot ? { bot } : {}) } as const;
    const sent = sendToComputer(deps, projectId, undefined, { kind: 'sentinel', draft: { ...draft }, ask: text });
    // Sent: its page there opens. Held (the computer named can't take it now): nothing is made, your words stay.
    if (sent !== 'here') return sent === 'sent';
    const made = await a.act(() => a.create({ ...draft, projectId: projectId ?? null }, runsWithHere().runsWith));
    if (!made) return false;
    a.open(made.id);
    void api.session.submit(text, { channel: botChannel(made.id) });
    return true;
  };
}
