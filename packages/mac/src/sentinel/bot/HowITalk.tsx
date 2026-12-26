import { MANNERS, type Manner, PERSONALITY, mannerOf } from '@beluga/core/sentinel/personality.js';
import type { Bot } from '@beluga/core/sentinel/model.js';
import { CreatureFace } from './Creature.js';
import s from './how-i-talk.module.css';

/**
 * Its personality, heard: the same bit of news as each one would bring it, so you pick by ear and
 * not by a description. A click changes it at once.
 */
export function HowITalk({ bot, onPick, compact }: { bot: Bot; onPick: (manner: Manner) => void; /** Without its own word on it (in the picker). */ compact?: boolean }) {
  const now = mannerOf(bot);
  const p = PERSONALITY[now];
  return (
    <div className={s.talk} data-compact={compact || undefined}>
      <div className={s.heard} aria-live="polite">
        <CreatureFace bot={bot} mood="happy" size={compact ? 30 : 34} />
        <div key={now} className={s.bubble}>
          <p>{p.says}</p>
          <span className={s.taps} aria-hidden="true">
            {p.taps.map((x, i) => (
              <b key={x} data-first={i ? undefined : ''}>
                {x}
              </b>
            ))}
          </span>
        </div>
      </div>
      <div className={s.all} role="radiogroup" aria-label="Personality">
        {MANNERS.map((m) => (
          <button key={m} type="button" role="radio" aria-checked={m === now} title={PERSONALITY[m].me} className={s.one} onClick={() => onPick(m)}>
            {PERSONALITY[m].label}
          </button>
        ))}
      </div>
      {compact ? null : <p className={s.me}>{p.me} What is true, and how bad it is, I always say plainly.</p>}
    </div>
  );
}
