import { useEffect, useRef, useState } from 'react';
import type { PillLevel } from '@beluga/shared/voice-pill.js';
import { Button, Segmented, cx } from '../components/ui.js';
import type { DictationState } from '../lib/dictation.js';
import { setPrefs, usePrefs } from '../lib/prefs.js';
import { DEFAULT_PILL, PILL_PRESETS, type PillAlign, type PillLook, type PillSide, pillLift, pillPresetOf } from '../voicepill/pill-look.js';
import { type Said, PillView } from '../voicepill/PillView.js';
import { Dial } from './FireSettings.js';
import { Group, Row, Switch } from './settings-controls.js';
import f from './fire-settings.module.css';
import s from './voice-settings.module.css';

/** The sliders' track: the menu-bar whale's soft blues. */
const WATER = ['#bfdcf7', '#7fb6ea'] as const;

/* ---------- The preview: somebody speaks, over and over ---------- */

const SPOKEN = ['Move', 'the', 'call', 'to', 'Thursday', 'and', 'tell', 'Mia', 'I’ll', 'bring', 'the', 'slides'];
const WORD_MS = 260;
const STARTS_MS = 500;
const ENDS_MS = STARTS_MS + SPOKEN.length * WORD_MS + 500;
const LEFT_MS = ENDS_MS + 1_000;
const LOOP_MS = LEFT_MS + 900;
const nothing = (): void => undefined;

/** A voice that isn't there: syllables, with a breath now and then. */
const voiceAt = (t: number): number => Math.max(0, 0.5 + 0.5 * Math.sin(t / 95) * Math.sin(t / 41)) * (Math.sin(t / 610) > -0.75 ? 0.75 : 0.08);
const levels = (): readonly PillLevel[] => {
  const now = performance.now();
  return Array.from({ length: 14 }, (_, i) => ({ at: now - (13 - i) * 30, level: voiceAt(now - (13 - i) * 30) }));
};

function Preview() {
  const prefs = usePrefs();
  const look = prefs.voiceLook;
  const [t, setT] = useState(LOOP_MS - 1);
  const still = prefs.reduceMotion || window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  // A change shows at once: it speaks again from the start when it was away.
  const began = useRef(performance.now());
  useEffect(() => {
    if (still) return setT(ENDS_MS - 1);
    const step = (): void => setT((performance.now() - began.current) % LOOP_MS);
    if ((performance.now() - began.current) % LOOP_MS > ENDS_MS) began.current = performance.now();
    const timer = setInterval(step, 130);
    return () => clearInterval(timer);
  }, [look, still]);
  const words = SPOKEN.slice(0, Math.max(0, Math.floor((t - STARTS_MS) / WORD_MS))).join(' ');
  const state: DictationState = t < ENDS_MS ? { kind: 'listening', since: 0, phrases: words ? [{ id: 0, status: 'done', text: words, live: true }] : [] } : { kind: 'off' };
  const said: Said | undefined = t >= ENDS_MS ? { kind: 'pasted', text: words } : undefined;
  return (
    <div className={s.stage}>
      <div className={s.screen} aria-hidden="true">
        <span className={s.fakeWindow}>
          <i />
          <i />
          <i />
        </span>
        <div className={s.place} style={{ [look.side]: `${pillLift(look) * 100}%` }}>
          <PillView state={state} levels={levels} there={t < LEFT_MS} said={said} boxed onCopy={nothing} onDrop={nothing} />
        </div>
      </div>
    </div>
  );
}

/* ---------- Where on the screen ---------- */

const SIDES: readonly PillSide[] = ['top', 'bottom'];
const ALIGNS: readonly PillAlign[] = ['left', 'center', 'right'];
const spotName = (side: PillSide, align: PillAlign): string => `${side === 'top' ? 'Top' : 'Bottom'} ${align === 'center' ? 'middle' : align}`;

function Spots({ look, onPick }: { readonly look: PillLook; readonly onPick: (p: Pick<PillLook, 'side' | 'align'>) => void }) {
  return (
    <div className={s.spots} role="radiogroup" aria-label="Where it sits">
      {SIDES.flatMap((side) =>
        ALIGNS.map((align) => {
          const on = look.side === side && look.align === align;
          return (
            <button key={side + align} type="button" role="radio" aria-checked={on} aria-label={spotName(side, align)} title={spotName(side, align)} className={cx(s.spot, on && s.spotOn)} onClick={() => onPick({ side, align })}>
              <span />
            </button>
          );
        }),
      )}
    </div>
  );
}

/** Settings › Voice › On-screen pill (BLG-1834): where it sits, its size, shape, movement and colour, on a small screen that shows it. */
export function VoicePillSettings() {
  const prefs = usePrefs();
  const look = prefs.voiceLook;
  const set = (patch: Partial<PillLook>): void => {
    const next = { ...look, ...patch };
    setPrefs({ voiceLook: { ...next, preset: pillPresetOf(next) } });
  };
  return (
    <Group title="On-screen pill">
      <Preview />
      <div className={f.presets} role="radiogroup" aria-label="Start from">
        {PILL_PRESETS.map((p) => (
          <button key={p.id} type="button" role="radio" aria-checked={look.preset === p.id} className={cx(f.preset, look.preset === p.id && f.on)} onClick={() => set(p.look)}>
            <span className={f.presetName}>{p.name}</span>
            <span className={f.presetBlurb}>{p.blurb}</span>
          </button>
        ))}
      </div>
      <Row label="Where it sits" detail={`${spotName(look.side, look.align)} of the screen you’re on.`}>
        <Spots look={look} onPick={set} />
      </Row>
      <Dial label="Distance" low="At the edge" high="Near the middle" value={look.lift} colors={WATER} onChange={(lift) => set({ lift })} />
      <Dial label="Size" low="Small" high="Large" value={look.size} colors={WATER} onChange={(size) => set({ size })} />
      <Row label="Shape">
        <Segmented label="Shape" radio value={look.form} onChange={(form) => set({ form })} options={[{ value: 'round', label: 'Round' }, { value: 'square', label: 'Square' }]} />
      </Row>
      <Row label="Moves with your voice">
        <Segmented label="Moves with your voice" radio value={look.motion} onChange={(motion) => set({ motion })} options={[{ value: 'bars', label: 'Bars' }, { value: 'wave', label: 'Wave' }, { value: 'dots', label: 'Dots' }]} />
      </Row>
      <Row label="Comes in">
        <Segmented label="Comes in" radio value={look.enter} onChange={(enter) => set({ enter })} options={[{ value: 'pop', label: 'Pop' }, { value: 'slide', label: 'Slide' }, { value: 'fade', label: 'Fade' }]} />
      </Row>
      <Row label="Colour">
        <Segmented label="Colour" radio value={look.color} onChange={(color) => set({ color })} options={[{ value: 'ink', label: 'Dark' }, { value: 'paper', label: 'Light' }, { value: 'accent', label: 'Accent' }]} />
      </Row>
      <Row label="Words in the pill" detail={prefs.voicePillWords ? 'Your last words glide by as you speak, and it closes to its bars when you pause.' : 'Only the pill shows while you speak.'}>
        <Switch label="Words in the pill" on={prefs.voicePillWords} onChange={(v) => setPrefs({ voicePillWords: v })} />
      </Row>
      {look.preset !== DEFAULT_PILL.preset ? (
        <div className={s.foot}>
          <Button size="small" variant="quiet" onClick={() => setPrefs({ voiceLook: DEFAULT_PILL })}>
            Back to the Default
          </Button>
        </div>
      ) : null}
    </Group>
  );
}
