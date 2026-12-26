import { type ReactNode, useState } from 'react';
import type { NotifyWhere, Sentinel, SentinelPatch } from '@beluga/core/sentinel/model.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { computerWord } from '../../lib/os-words.js';
import { Creature, CreatureFace } from '../bot/Creature.js';
import { sayHi } from '../bot/speak.js';
import { newsComes } from '../bot/visits.js';
import s from './tells.module.css';

type Way = 'corner' | 'note' | 'phone' | 'voice';

/**
 * How it reaches you, as you would see it: a small desk with your computer and your phone. Each part
 * is its own switch: the character in the corner, a notification, your phone, its voice. Our chat
 * always has it, so that one is just there.
 */
export function Tells({ item, save }: { item: Sentinel; save: (patch: SentinelPatch) => void }) {
  const me = botOf(item);
  const on: Readonly<Record<Way, boolean>> = { corner: newsComes(item), note: item.notify === 'mac' || item.notify === 'both', phone: item.notify === 'phone' || item.notify === 'both', voice: Boolean(me.voice) };
  // Not turned off by you, only quiet with its notifications: a question still comes.
  const asksOnly = !on.corner && me.visits === undefined;
  // What you point at says what it is; else, what is on.
  const [over, setOver] = useState<Way>();
  const flip = (w: Way): void => {
    if (w === 'corner') return save({ bot: { visits: !on.corner } });
    if (w === 'voice') {
      if (!on.voice) sayHi(me.name);
      return save({ bot: { voice: !on.voice } });
    }
    const [mac, phone] = [w === 'note' ? !on.note : on.note, w === 'phone' ? !on.phone : on.phone];
    save({ notify: (mac && phone ? 'both' : mac ? 'mac' : phone ? 'phone' : 'off') satisfies NotifyWhere });
  };
  const says: Readonly<Record<Way, string>> = { corner: 'I swim into the corner of Beluga', note: `A notification on your ${computerWord()}`, phone: 'A notification on your phone', voice: 'I say it out loud' };
  const part = (way: Way) => ({ way, on: on[way], label: says[way], onClick: () => flip(way), point: (yes: boolean) => setOver(yes ? way : undefined) });
  const all = (Object.keys(on) as Way[]).filter((w) => on[w]);
  return (
    <section className={s.tells} aria-label="How I reach you">
      <h3>How I reach you</h3>
      <div className={s.desk}>
        <div className={s.screen}>
          <span className={s.bar} aria-hidden="true" />
          <div className={s.chat} aria-hidden="true">
            <i />
            <i />
            <span>
              <CreatureFace bot={me} mood="idle" size={15} />
              <b />
            </span>
          </div>
          <Part {...part('note')}>
            <Banner bot={me} />
          </Part>
          <Part {...part('corner')}>
            <span className={s.word} />
            <Creature bot={me} mood="happy" size={54} still />
          </Part>
        </div>
        <span className={s.foot} aria-hidden="true" />
        <Part {...part('voice')}>
          <svg viewBox="0 0 30 40" aria-hidden="true">
            <path d="M5 13a10 10 0 0 1 0 14M12 8a18 18 0 0 1 0 24M19 3a26 26 0 0 1 0 34" />
          </svg>
        </Part>
        <Part {...part('phone')}>
          <span className={s.phone}>
            <Banner bot={me} />
          </span>
        </Part>
      </div>
      <p aria-live="polite">{over === 'corner' && asksOnly ? 'I swim into the corner only when I need your answer' : over ? `${says[over]}: ${on[over] ? 'on' : 'off'}` : all.length ? 'Tap a part to turn it on or off. Our chat always has it.' : asksOnly ? 'Only in our chat, and in the corner when I need your answer. Tap a part to turn it on.' : 'Only in our chat. Tap a part to turn it on.'}</p>
    </section>
  );
}

function Part({ way, on, label, onClick, point, children }: { way: Way; on: boolean; label: string; onClick: () => void; point: (yes: boolean) => void; children: ReactNode }) {
  return (
    <button type="button" role="switch" aria-checked={on} aria-label={label} className={s.part} data-way={way} data-on={on || undefined} onClick={onClick} onPointerEnter={() => point(true)} onPointerLeave={() => point(false)} onFocus={() => point(true)} onBlur={() => point(false)}>
      {children}
    </button>
  );
}

const Banner = ({ bot }: { bot: Parameters<typeof CreatureFace>[0]['bot'] }) => (
  <span className={s.banner}>
    <CreatureFace bot={bot} mood="idle" size={16} />
    <b />
  </span>
);
