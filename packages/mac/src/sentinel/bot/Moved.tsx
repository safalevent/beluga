import { useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import type { Sentinel } from '@beluga/core/sentinel/model.js';
import { useDark } from '../../lib/use-dark.js';
import { Creature, coatStyle } from './Creature.js';
import { Cta, Ctas } from './Ctas.js';
import { Water } from './Water.js';
import s from './pod.module.css';

const TOLD = 'sentinel.whales.told';
const told = (): boolean => {
  try {
    return localStorage.getItem(TOLD) === '1';
  } catch {
    return true;
  }
};
/** Made before they were whales: one from then has a face, worked out for it, and no personality picked. */
const before = (x: Sentinel): boolean => !x.from && x.bot?.manner === undefined;

/** Once, to somebody whose sentinels are from before: who these are, and that nothing was lost. */
export function Moved({ items }: { items: readonly Sentinel[] }) {
  const dark = useDark();
  const [gone, setGone] = useState(told);
  const theirs = items.filter(before);
  if (gone || !theirs.length) return null;
  const close = (): void => {
    try {
      localStorage.setItem(TOLD, '1');
    } catch {
      // Not kept: it says so once more next time.
    }
    setGone(true);
  };
  return (
    <section className={s.moved} style={coatStyle('lagoon', dark)} aria-label="Your sentinels are whales now">
      <Water />
      <span className={s.movedWho}>
        {theirs.slice(0, 3).map((x) => (
          <Creature key={x.id} bot={botOf(x)} mood="happy" size={64} />
        ))}
      </span>
      <div className={s.movedWords}>
        <strong>Your sentinels are whales now</strong>
        <span>Same jobs, same times, everything kept. Each has a name, a face and a chat of its own.</span>
      </div>
      <Ctas>
        <Cta main onTap={close}>
          Got It
        </Cta>
      </Ctas>
    </section>
  );
}
