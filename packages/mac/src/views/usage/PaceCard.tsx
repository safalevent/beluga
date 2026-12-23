import { useEffect, useRef, useState } from 'react';
import { type Pace, SPEAK_WPM } from '@beluga/shared/typing-pace.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { cx } from '../../components/ui.js';
import { Card } from './parts.js';
import { compact } from './usage-model.js';
import s from './pace.module.css';

/** The race: how long speaking takes on screen (typing takes as much longer as it does for you). */
const SPOKEN_S = 2.2;
const SLOWEST_S = 12;
/** A line of words, as their widths. */
const WORDS = [5, 3, 7, 4, 9, 2, 6, 4, 8, 3, 5, 7, 2, 6, 4] as const;

const clock = (seconds: number): string => (seconds < 90 ? `${Math.max(1, Math.round(seconds))} s` : `${Math.floor(seconds / 60)} min ${Math.round(seconds % 60)} s`);

/** A stretch of time with its two largest parts: "2 days 5 h", "7 h 12 min", "18 min". */
export function stretch(ms: number): ReadonlyArray<{ readonly n: number; readonly unit: string }> {
  const min = Math.round(ms / 60_000);
  const parts = [
    { n: Math.floor(min / 1440), unit: Math.floor(min / 1440) === 1 ? 'day' : 'days' },
    { n: Math.floor(min / 60) % 24, unit: 'h' },
    { n: min % 60, unit: 'min' },
  ];
  const first = parts.findIndex((p) => p.n > 0);
  return first < 0 ? [{ n: min, unit: 'min' }] : parts.slice(first, first + 2).filter((p) => p.n > 0);
}
const said = (ms: number): string => stretch(ms).map((p) => `${p.n} ${p.unit}`).join(' ');

/** One runner: the same words, written at its own speed. */
function Runner({ icon, name, seconds, time, className }: { readonly icon: IconName; readonly name: string; readonly seconds: number; readonly time: string; readonly className: string | undefined }) {
  const words = WORDS.map((w, i) => <i key={i} style={{ flexGrow: w }} />);
  return (
    <div className={cx(s.runner, className)} style={{ '--takes': `${seconds}s` } as React.CSSProperties}>
      <span className={s.who}>
        <Icon name={icon} size={13} /> {name}
      </span>
      <span className={s.lane} aria-hidden="true">
        <span className={s.words}>{words}</span>
        <span className={cx(s.words, s.written)}>{words}</span>
        <span className={s.head} />
      </span>
      <span className={s.time}>{time}</span>
    </div>
  );
}

/** How fast you type beside speaking, as a race over your usual prompt, and the time dictating would have saved. */
export function PaceCard({ pace, stretchWords }: { readonly pace: Pace; /** "this month": when those words were typed. */ readonly stretchWords: string }) {
  const race = useRef<HTMLDivElement>(null);
  const [run, setRun] = useState(0);
  // It runs once you can see it, and again when you point at it.
  useEffect(() => {
    const el = race.current;
    if (!el) return;
    const seen = new IntersectionObserver(([e]) => {
      if (!e!.isIntersecting) return;
      setRun((n) => n + 1);
      seen.disconnect();
    }, { threshold: 0.6 });
    seen.observe(el);
    return () => seen.disconnect();
  }, []);
  const each = pace.perPrompt || 40;
  const slower = SPEAK_WPM / pace.wpm;
  const nothing = pace.words === 0;
  return (
    <Card label="Typing and speaking" className={s.card}>
      <div className={s.fit}>
        <div className={s.sides}>
          <div className={s.side}>
            <p className={s.lead}>{pace.known ? 'You type' : 'An average typist does'}</p>
            <p className={s.figure}>
              {pace.wpm}
              <small>words a minute</small>
            </p>
            <div ref={race} className={s.race} data-run={run ? '' : undefined} key={run} onPointerEnter={() => run && setRun((n) => n + 1)}>
              <Runner icon="keyboard" name="Typed" seconds={Math.min(SLOWEST_S, SPOKEN_S * slower)} time={clock((each / pace.wpm) * 60)} className={s.typed} />
              <Runner icon="mic" name="Spoken" seconds={SPOKEN_S} time={clock((each / SPEAK_WPM) * 60)} className={s.spoken} />
            </div>
            <p className={s.note}>
              {pace.known ? null : (
                <>
                  <span className={s.learning} role="progressbar" aria-label="Getting to know your speed" aria-valuenow={Math.round(pace.learnt * 100)}>
                    <span style={{ transform: `scaleX(${pace.learnt})` }} />
                  </span>
                  Your own speed shows after a minute of typing.{' '}
                </>
              )}
              {pace.perPrompt ? `Your usual prompt, ${pace.perPrompt} words.` : 'A prompt of 40 words.'} People speak about {SPEAK_WPM} a minute.
            </p>
          </div>
          <div className={cx(s.side, s.savings)}>
            {nothing ? (
              <p className={s.quiet}>Nothing typed {stretchWords} yet. Send a few prompts, and the time dictation could save you shows here.</p>
            ) : pace.couldSave < 60_000 ? (
              <>
                <p className={s.lead}>Nothing to save</p>
                <p className={s.quiet}>{pace.wpm >= SPEAK_WPM ? 'You type as fast as people speak.' : `You typed about ${compact(pace.words)} words ${stretchWords}: too few to make a difference.`}</p>
              </>
            ) : (
              <>
                <p className={s.lead}>Dictating could have saved you</p>
                <p className={cx(s.figure, s.saved)} aria-label={said(pace.couldSave)}>
                  {stretch(pace.couldSave).map((p) => (
                    <span key={p.unit}>
                      {p.n}
                      <small>{p.unit}</small>
                    </span>
                  ))}
                </p>
                <p className={s.note}>
                  You typed about {compact(pace.words)} words by hand {stretchWords}.
                </p>
              </>
            )}
            {pace.saved >= 60_000 ? (
              <p className={s.already}>
                <Icon name="mic" size={13} /> Dictation saved you {said(pace.saved)} already
              </p>
            ) : null}
          </div>
        </div>
      </div>
    </Card>
  );
}
