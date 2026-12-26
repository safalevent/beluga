/**
 * How the voice pill over the screen looks and where it sits (BLG-1834; Settings › Voice › On-screen
 * pill). Kept on this computer (UiPrefs.voiceLook). No window here, so it's tested on its own.
 */

export type PillSide = 'bottom' | 'top';
export type PillAlign = 'left' | 'center' | 'right';
/** Its corners. Always a tab with the bars that curves into the line of words, once that's wide enough. */
export type PillForm = 'round' | 'square';
/** What moves with your voice. */
export type PillMotion = 'bars' | 'wave' | 'dots';
export type PillEnter = 'pop' | 'slide' | 'fade';
export type PillColor = 'ink' | 'paper' | 'accent';

export interface PillLook {
  readonly preset: string;
  readonly side: PillSide;
  readonly align: PillAlign;
  /** 0: at the edge of the screen, 1: near its middle. */
  readonly lift: number;
  /** 0: small, 1: large. */
  readonly size: number;
  readonly form: PillForm;
  readonly motion: PillMotion;
  readonly enter: PillEnter;
  readonly color: PillColor;
}
type LookPart = Omit<PillLook, 'preset'>;

const CLASSIC: LookPart = { side: 'bottom', align: 'center', lift: 0.25, size: 0.25, form: 'round', motion: 'bars', enter: 'pop', color: 'ink' };

export const PILL_PRESETS: ReadonlyArray<{ readonly id: string; readonly name: string; readonly blurb: string; readonly look: LookPart }> = [
  { id: 'classic', name: 'Classic', blurb: 'Dark, a little above the bottom', look: CLASSIC },
  { id: 'quiet', name: 'Quiet', blurb: 'Small dots at the very edge', look: { ...CLASSIC, lift: 0, size: 0, motion: 'dots', enter: 'fade' } },
  { id: 'caption', name: 'Captions', blurb: 'Large words, easy to read', look: { ...CLASSIC, lift: 0.35, size: 0.85, form: 'square', motion: 'wave', enter: 'fade' } },
  { id: 'top', name: 'Up Top', blurb: 'Light, under the top edge', look: { ...CLASSIC, side: 'top', lift: 0.05, motion: 'wave', enter: 'slide', color: 'paper' } },
];
export const DEFAULT_PILL: PillLook = { ...CLASSIC, preset: 'classic' };

const KEYS = Object.keys(CLASSIC) as ReadonlyArray<keyof LookPart>;
export const pillPresetOf = (look: LookPart): string => PILL_PRESETS.find((p) => KEYS.every((k) => p.look[k] === look[k]))?.id ?? 'custom';

const unit = (v: unknown, d: number): number => (typeof v === 'number' && Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : d);
const one = <T extends string>(v: unknown, of: readonly T[], d: T): T => (of.includes(v as T) ? (v as T) : d);

/** Saved settings made whole: anything unknown goes back to the default. */
export function pillLookOf(saved: unknown): PillLook {
  const s = (saved && typeof saved === 'object' ? saved : {}) as Partial<Record<keyof PillLook, unknown>>;
  const look: LookPart = {
    side: one(s.side, ['bottom', 'top'], CLASSIC.side),
    align: one(s.align, ['left', 'center', 'right'], CLASSIC.align),
    lift: unit(s.lift, CLASSIC.lift),
    size: unit(s.size, CLASSIC.size),
    form: one(s.form, ['round', 'square'], CLASSIC.form),
    motion: one(s.motion, ['bars', 'wave', 'dots'], CLASSIC.motion),
    enter: one(s.enter, ['pop', 'slide', 'fade'], CLASSIC.enter),
    color: one(s.color, ['ink', 'paper', 'accent'], CLASSIC.color),
  };
  return { ...look, preset: pillPresetOf(look) };
}

/** How much larger than drawn: 0.8 to 1.6, and as drawn by default. */
export const pillScale = (look: Pick<PillLook, 'size'>): number => 0.8 + look.size * 0.8;
/** How far from its edge, as a share of the screen's height. */
export const pillLift = (look: Pick<PillLook, 'lift'>): number => look.lift * 0.4;
