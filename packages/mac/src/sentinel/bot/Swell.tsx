/** A swell without a seam: the same at its start, half way and end, so it can drift for ever by half its width. */
const swell = (y: number, high: number, shift: number): string =>
  `M${Array.from({ length: 121 }, (_, i) => `${i * 10} ${(y + high * (Math.sin((i / 30) * 2 * Math.PI + shift) + 0.5 * Math.sin((i / 20) * 2 * Math.PI + 2 * shift))).toFixed(1)}`).join('L')}V60H0Z`;
const WAVES = { back: swell(18, 6.5, 0.4), front: swell(14, 5, 2.6) } as const;

/** Twice as wide as what it is in (the class says so), for its drift. */
export const Swell = ({ wave, className }: { wave: keyof typeof WAVES; className: string }) => (
  <svg className={className} viewBox="0 0 1200 60" preserveAspectRatio="none" aria-hidden="true">
    <path d={WAVES[wave]} />
  </svg>
);
