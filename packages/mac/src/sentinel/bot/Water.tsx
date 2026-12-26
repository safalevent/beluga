import s from './creature.module.css';

/** A sentinel's own water: two slow swells in its colour, at the foot of whatever it is in. */
export const Water = ({ className }: { className?: string }) => (
  <svg className={[s.water, className].filter(Boolean).join(' ')} viewBox="0 0 600 60" preserveAspectRatio="none" aria-hidden="true">
    <path d="M0 26C70 8 130 8 200 22S340 44 420 28 540 8 600 20V60H0Z" />
    <path d="M0 40C90 26 150 28 230 38S380 52 460 40 560 28 600 36V60H0Z" />
  </svg>
);
