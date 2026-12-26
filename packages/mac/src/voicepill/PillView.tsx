import type { PillLevel } from '@beluga/shared/voice-pill.js';
import { type CSSProperties, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { dictationWave, type DictationState, gettingLine } from '../lib/dictation.js';
import { usePrefs } from '../lib/prefs.js';
import { VoicePill } from '../voice/VoicePill.js';
import { pillScale } from './pill-look.js';
import { CORNERS, curvesFrom, PillShape, TAB } from './PillShape.js';
import { Teleprompter } from './Teleprompter.js';
import s from './voicepill.module.css';

/** The voice pill itself, drawn from what's going on: over other apps (VoicePillWindow.tsx), in a browser's page, and in Settings' preview. */

const wordsOf = (d: DictationState): string => (d.kind === 'listening' || d.kind === 'writing' ? d.phrases.map((p) => p.text ?? '').join(' ').trim() : '');

/** The words drift away when you've been quiet this long, and come back with the next one. */
const QUIET_MS = 2_600;
/** Its size: a round mark, the bars alone, or the bars in a tab on one line of words (PillShape.tsx). */
const ROUND = 36;
const BARS = { width: TAB, height: 30 };
const OPEN = 54;
/** The room beside the words, and before what it says at the end (after its mark). */
const SIDES = 40;
const MARK = 58;
/** The card that asks, and how long it waits for you: esc meant to let go. */
const CARD = 348;
const ASKS_MS = 12_000;

/** The last word on it: where your words went, or what went wrong. */
export type SaidKind = 'pasted' | 'unsure' | 'copied' | 'moved' | 'waits' | 'error';
export interface Said {
  readonly kind: SaidKind;
  readonly text: string;
}
const MARKS: Readonly<Record<SaidKind, 'alert' | 'copy' | 'check'>> = { pasted: 'check', waits: 'check', unsure: 'copy', copied: 'copy', moved: 'copy', error: 'alert' };

interface PillProps {
  readonly state: DictationState;
  readonly there: boolean;
  readonly said?: Said | undefined;
  /** A model works on what you said: what it's doing. */
  readonly shaping?: string | undefined;
  readonly levels?: () => readonly PillLevel[];
  /** It shows in a box of a page (a preview), not in a window of its own. */
  readonly boxed?: boolean;
  readonly onCopy: () => void;
  readonly onDrop: () => void;
}

/** The pill, from what's going on: never larger than what it says. */
export function PillView({ state: d, there, said, shaping, levels = dictationWave, boxed, onCopy, onDrop }: PillProps) {
  const prefs = usePrefs();
  const look = prefs.voiceLook;
  const words = prefs.voicePillWords ? wordsOf(d) : '';
  const [resting, setResting] = useState(false);
  useEffect(() => {
    setResting(false);
    if (!words) return;
    const t = setTimeout(() => setResting(true), QUIET_MS);
    return () => clearTimeout(t);
  }, [words]);
  const news = said && said.kind !== 'pasted' ? said.text : shaping ? shaping : d.kind === 'getting' && d.progress > 0 ? gettingLine(d) : '';
  // What leaves keeps its text while it fades.
  const kept = useRef({ words: '', news: '' });
  if (words) kept.current.words = words;
  if (!there && !words) kept.current.words = '';
  if (news) kept.current.news = news;
  const asks = d.kind === 'kept' && there;
  const talking = Boolean(words) && !resting && !news;
  const open = !asks && (talking || Boolean(news));
  const [wide, setWide] = useState({ words: 0, news: 0 });
  const [tall, setTall] = useState(OPEN);
  const line = news ? wide.news : wide.words;
  const width = asks ? CARD : !there ? ROUND : said ? (open ? MARK + line : ROUND) : open ? Math.max(BARS.width, line + SIDES) : BARS.width;
  const height = asks ? tall : !there || said ? ROUND : open ? OPEN : BARS.height;
  const style = { '--pill-scale': pillScale(look), '--pill-corner': `${CORNERS[look.form].plain}px` } as CSSProperties;
  return (
    <div
      className={cx(s.stage, boxed && s.boxed, there && s.there, Boolean(said) && s.done, open && s.open, asks && s.asks, Boolean(shaping) && !said && s.shaping)}
      style={style}
      data-side={look.side}
      data-align={look.align}
      data-enter={look.enter}
      data-color={look.color}
      role="status"
    >
      <div className={s.shell} style={{ width, height }}>
        <PillShape shoulders={open && !said && width >= curvesFrom(CORNERS[look.form])} corners={CORNERS[look.form]} />
        <div className={s.inside}>
        <div className={s.lead}>
          <VoicePill levels={levels} listening={d.kind === 'listening'} motion={look.motion} color={look.color === 'paper' ? '#1c1c1f' : '#fff'} {...(s.bars ? { className: s.bars } : {})} />
          <span className={s.mark} aria-hidden="true">
            <Icon name={said ? MARKS[said.kind] : 'check'} size={16} />
          </span>
        </div>
        <div className={s.after}>
          <Teleprompter key={`w${there}`} text={kept.current.words} away={!talking || asks} onWidth={(w) => setWide((x) => (x.words === w ? x : { ...x, words: w }))} />
          <Teleprompter key={`n${Boolean(said)}`} text={kept.current.news} quiet fromStart={Boolean(said)} away={!news || asks} onWidth={(w) => setWide((x) => (x.news === w ? x : { ...x, news: w }))} />
        </div>
        {d.kind === 'kept' ? <Keep words={d.words} waits={d.waits} onCopy={onCopy} onDrop={onDrop} onTall={setTall} /> : null}
        </div>
      </div>
    </div>
  );
}

/** Esc stopped it: copy what you said, or let it go. A line runs out as it waits; the pointer on it holds it. */
function Keep({ words, waits, onCopy, onDrop, onTall }: { readonly words: string; /** You may be away: no time runs out. */ readonly waits: boolean; readonly onCopy: () => void; readonly onDrop: () => void; readonly onTall: (height: number) => void }) {
  const card = useRef<HTMLDivElement>(null);
  const [held, setHeld] = useState(false);
  const drop = useRef(onDrop);
  drop.current = onDrop;
  useLayoutEffect(() => onTall(card.current!.offsetHeight), [words]);
  useEffect(() => {
    if (held || waits) return;
    const t = setTimeout(() => drop.current(), ASKS_MS);
    return () => clearTimeout(t);
  }, [held, waits]);
  return (
    <div ref={card} className={s.keep} role="group" aria-label="Keep what you said?" onPointerEnter={() => setHeld(true)} onPointerLeave={() => setHeld(false)}>
      <strong className={s.ask}>Keep what you said?</strong>
      <p className={s.what}>{words}</p>
      <div className={s.answers}>
        <button type="button" className={s.drop} onClick={onDrop}>
          Discard <kbd>esc</kbd>
        </button>
        <button type="button" className={s.copy} onClick={onCopy}>
          Copy <kbd>↩</kbd>
        </button>
      </div>
      {held || waits ? null : <span className={s.runs} style={{ animationDuration: `${ASKS_MS}ms` }} aria-hidden="true" />}
    </div>
  );
}
