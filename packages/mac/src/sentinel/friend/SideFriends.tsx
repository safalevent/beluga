import { useMemo } from 'react';
import type { WhaleShares } from '@beluga/core/friend-share/whale-model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { useActions } from '../../lib/actions.js';
import { useApp } from '../../lib/beluga.js';
import { useDark } from '../../lib/use-dark.js';
import { CreatureFace, type CreatureProps, coatStyle } from '../bot/Creature.js';
import { Water } from '../bot/Water.js';
import s from '../side-needs.module.css';

interface FriendWaits {
  readonly key: string;
  readonly look: CreatureProps['bot'] & { readonly name: string };
  readonly job: string;
  readonly asks: string;
  /** The whale it is about; none: one you don't have yet, whose card is on the pod's page. */
  readonly whale?: string;
}

/** What friends wait for: an offer, a change to use, a variable. Each is read before it is answered, so it is answered where all of it shows. */
export function friendWaits({ offers, shares, asks: wanted }: WhaleShares, items: readonly Sentinel[]): readonly FriendWaits[] {
  const about = (id: string, key: string, asks: string): FriendWaits[] => {
    const item = items.find((x) => x.id === id);
    return item ? [{ key, look: botOf(item), job: item.name, asks, whale: id }] : [];
  };
  return [
    ...offers.map((o) => ({ key: o.id, look: o.def.look, job: o.def.name, asks: o.clone ? `${o.name} has it for you` : `${o.name} shares it with you` })),
    ...shares.flatMap((x) => (x.waits && !x.waits.later ? about(x.sentinelId, x.id, `${x.name}’s change waits for your yes`) : [])),
    ...wanted.flatMap((x) => about(x.sentinelId, x.id, `${x.name} asks for ${x.variable}`)),
  ];
}

export function useFriendWaits(): readonly FriendWaits[] {
  const whales = useApp((st) => st.whales);
  const items = useApp((st) => st.sentinel.items);
  return useMemo(() => friendWaits(whales, items), [whales, items]);
}

/** Them in the sidebar's Needs You, over the whales that ask something themselves. */
export function SideFriends({ waits }: { waits: readonly FriendWaits[] }) {
  const actions = useActions();
  const dark = useDark();
  if (!waits.length) return null;
  return (
    <div className={s.list} role="list" aria-label="From your friends">
      {waits.map((w) => (
        <div key={w.key} role="listitem" className={s.one} data-friend-waits={w.key} style={coatStyle(w.look.tint, dark)}>
          <button type="button" className={s.head} title={`${w.look.name} · ${w.job}`} onClick={() => actions.run({ type: 'view', view: w.whale ? { kind: 'sentinel_page', id: w.whale } : { kind: 'sentinel' } })}>
            <span className={s.face}>
              <CreatureFace bot={w.look} mood="asking" size={26} />
            </span>
            <span className={s.text}>
              <span className={s.who}>
                {w.look.name}
                <span>{w.job}</span>
              </span>
              <span className={s.asks}>{w.asks}</span>
            </span>
          </button>
          <Water className={s.water} />
        </div>
      ))}
    </div>
  );
}
