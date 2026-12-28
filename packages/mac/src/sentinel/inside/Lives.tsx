import { botOf } from '@beluga/core/sentinel/bot.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { Icon } from '../../components/Icon.js';
import { MachineMark } from '../../machines/MachineMark.js';
import { Creature } from '../bot/Creature.js';
import { Water } from '../bot/Water.js';
import { type SentinelHome, useSentinelMoves } from '../move-to.js';
import { useApp } from '../../lib/beluga.js';
import { Portable } from '../Portable.js';
import { useItsFactory } from '../place.js';
import { WithFriend } from '../friend/WithFriend.js';
import { useShareOf } from '../friend/use-whales.js';
import s from './lives.module.css';

/** What living there means for its work. */
const MEANS: Readonly<Record<SentinelHome['kind'], string>> = {
  here: 'While it is awake',
  computer: 'While it is on',
  factory: 'Day and night',
};

/**
 * Where it lives: the places it can, each in its own bit of water, and it in one of them. A click on
 * another sends it there with all it has. Only for someone with more than one place: with just this
 * computer there is nothing to say.
 */
export function Lives({ item }: { item: Sentinel }) {
  const moves = useSentinelMoves(item);
  const lacks = useApp((st) => st.sentinel.lacks?.[item.id]);
  const factory = useItsFactory(item);
  const share = useShareOf(item.id);
  // Shared with a friend it stays where it is; else a friend is one more place it could go on at.
  if (share || !moves || moves.homes.length < 2) {
    if (!share && (item.from || item.friend || item.askedBy || !item.steps.length)) return null;
    return (
      <section className={s.lives} aria-label={share ? 'Where I live' : 'Share me'}>
        <h3>{share ? 'Where I live' : 'Share me'}</h3>
        <WithFriend item={item} />
      </section>
    );
  }
  const me = botOf(item);
  const now = moves.homes.find((h) => h.now)!;
  const lost = item.from !== undefined && !factory?.online;
  return (
    <section className={s.lives} aria-label="Where I live">
      <h3>Where I live</h3>
      <div className={s.homes} role="radiogroup" aria-label="Where I live">
        {moves.homes.map((h) => (
          <button key={h.id} type="button" role="radio" aria-checked={h.now} aria-label={`${h.name}${h.off ? `: ${h.off}` : ''}`} className={s.home} disabled={!h.now && !h.go} title={h.off} onClick={() => h.go?.()}>
            <span className={s.sky}>
              <span className={s.mark}>{h.kind === 'factory' ? <Icon name="factory" size={18} /> : h.machine ? <MachineMark machine={h.machine} size={16} /> : <Icon name="laptop" size={18} />}</span>
              {h.now ? (
                <span className={s.it}>
                  <Creature bot={me} mood={item.paused ? 'asleep' : 'idle'} size={62} still />
                </span>
              ) : null}
              <Water />
            </span>
            <span className={s.words}>
              <strong>{h.name}</strong>
              <span>{h.off ?? (h.now && lost ? 'Can’t be reached now' : MEANS[h.kind])}</span>
            </span>
          </button>
        ))}
      </div>
      <p>
        {lost
          ? `I’m on ${now.name}, and I can’t hear from it now. What you see is what I said last.`
          : now.kind === 'factory'
            ? `I work on ${now.name}, also while your computer is off.`
            : moves.homes.some((h) => h.kind === 'factory' && h.go)
              ? 'On a factory I would go on while your computer is off. Click one and I move, with everything I know.'
              : 'Click another place and I move there, with everything I know.'}
      </p>
      {lacks ? <p data-lacks-here="">{`Another computer of yours runs me, because this one doesn’t have ${lacks}. What I find is here too.`}</p> : null}
      <Portable item={item} />
      <WithFriend item={item} />
    </section>
  );
}
