import { type Access, type Sentinel, type SentinelPatch, accessRank } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { Avatar } from '../../components/ui.js';
import { useApp } from '../../lib/beluga.js';
import { Creature } from '../bot/Creature.js';
import { useSentinelActions } from '../use-sentinel.js';
import s from './reach.module.css';

/** What it does, from first to last, and how far it has to be let for it. */
const WORK: ReadonlyArray<{ readonly icon: IconName; readonly label: string; readonly access: Access }> = [
  { icon: 'eye', label: 'Look', access: 'look' },
  { icon: 'pencil', label: 'Change', access: 'work' },
  { icon: 'pr', label: 'Pull request', access: 'work' },
  { icon: 'merge', label: 'Merge', access: 'ship' },
];
const SAYS: Readonly<Record<Access, string>> = {
  look: 'I look and tell you. The rest is yours.',
  work: 'I make the change in a copy and open a pull request. You merge it.',
  ship: 'I do all of it. Before I merge, I ask, and you tap Merge.',
};

/**
 * Where it stops and comes to you: its work in a row, coloured as far as it goes by itself, and you
 * standing where it hands over. A click on a thing lets it go that far.
 */
export function Reach({ item, save }: { item: Sentinel; save: (patch: SentinelPatch) => void }) {
  const a = useSentinelActions();
  const me = useApp((st) => ({ name: st.self?.name ?? 'You', id: st.selfId }), (x, y) => x.name === y.name && x.id === y.id);
  // It merges alone: its merge step doesn't ask (Under the Hood turns that on, with a warning).
  const alone = item.access === 'ship' && item.steps.some((x) => x.kind === 'merge' && !x.require.approval);
  const go = (access: Access): void => {
    if (access === item.access) return;
    // Less than its steps need: say which one, before it is refused.
    if (accessRank(access) < accessRank(item.access)) {
      const needs = item.steps.find((st) => (st.kind === 'merge' && access !== 'ship') || ((st.kind === 'pr' || (st.kind === 'claude' && st.where === 'worktree')) && access === 'look'));
      if (needs) return void a.act(() => Promise.reject(new Error(`“${needs.name}” goes further than that: take that step out first`)));
    }
    save({ access });
  };
  const mine = (access: Access): boolean => accessRank(access) <= accessRank(item.access);
  return (
    <section className={s.reach} aria-label="When I check with you">
      <h3>When I check with you</h3>
      <div className={s.road} data-to={alone ? 'end' : item.access} role="radiogroup" aria-label="How far I go by myself">
        <span className={s.it} aria-hidden="true" data-perk>
          <Creature bot={botOf(item)} mood={item.paused ? 'asleep' : 'idle'} size={60} still />
        </span>
        {(['look', 'work', 'ship'] as const).map((access) => (
          <button key={access} type="button" role="radio" aria-checked={access === item.access} aria-label={SAYS[access]} className={s.part} data-access={access} onClick={() => go(access)}>
            {WORK.filter((w) => w.access === access).map((w) => (
              <span key={w.label} className={s.thing} data-mine={mine(access) || undefined}>
                <i>
                  <Icon name={w.icon} size={16} />
                </i>
                {w.label}
              </span>
            ))}
          </button>
        ))}
        <span className={s.you} aria-hidden="true">
          <Avatar name={me.name} id={me.id} size={26} />
        </span>
      </div>
      <p>{alone ? 'I do all of it by myself, and merge once the checks pass.' : SAYS[item.access]}</p>
    </section>
  );
}
