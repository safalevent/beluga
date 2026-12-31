import { movingFrom, type Piece, runsOf } from '@beluga/shared/voice-glyphs.js';
import { memo, type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { Button, Tip, cx } from '../components/ui.js';
import { thisComputer } from '../lib/os-words.js';
import { accelLabel } from '../lib/dictation-model.js';
import { answerDictation, aroundWords, askingIn, asksIn, clearDictationError, dictatingInto, dictationRun, dictationWave, type DictationState, doneLanding, errorIn, finishDictation, gettingLine, holdsItsWords, type Landed, landedIn, pickWriter, stopDictation, toggleDictation, useDictation, LOCAL_MODEL, warmDictation, writerName } from '../lib/dictation.js';
import { type Question, questionOf } from '../lib/dictation-question.js';
import { TINYASR_KNOWS } from '@beluga/shared/voice-models.js';
import { joinPhrases } from '@beluga/shared/voice-phrases.js';
import { usePrefs } from '../lib/prefs.js';
import { chordLabel } from '../lib/shortcuts-model.js';
import { HarpEdge } from '../voice/HarpEdge.js';
import { useTyped } from '../voice/use-typed.js';
import s from './dictation.module.css';

/**
 * The composer's voice (BLG-145, BLG-1778): the message box itself listens. Its top edge becomes strings
 * that swing with your voice, and holds a slowly beating bead of light while you're quiet (voice/HarpEdge.tsx), and your words
 * rise into the very place they'll have in the box, letter by letter, so nothing moves when they become
 * text. When you're done, all of it goes into the field at once, and the last letters still run in over
 * it before the field shows itself. Beside them only esc, and the check that takes them (in place of Send). Still for reduced motion.
 */

const reduced = (): boolean => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

/** Esc, and the check that takes the words. */
export function VoiceKeys({ kind, send, onStop }: { readonly kind: DictationState['kind']; /** They're sent right away. */ readonly send?: boolean; readonly onStop: () => void }) {
  const ready = kind === 'listening';
  const does = send === undefined ? 'Write it in' : send ? 'Send it' : `Write it in · ${chordLabel('Cmd+Enter')} sends it`;
  return (
    <span className={s.controls} data-voice-keep="">
      <Tip label="Stop" keys="esc">
        <button type="button" className={s.esc} aria-label="Stop" onMouseDown={(e) => e.preventDefault()} onClick={onStop}>
          esc
        </button>
      </Tip>
      <Tip label={ready ? does : kind === 'writing' ? 'Writing down the last of it…' : 'Getting ready…'} {...(ready ? { keys: '↩' } : {})}>
        <button type="button" className={s.check} aria-label={send ? 'Send it' : 'Write it in'} disabled={!ready} onMouseDown={(e) => e.preventDefault()} onClick={() => void finishDictation()}>
          {ready ? <Icon name="check" size={14} /> : <span className={s.dots}><i /><i /><i /></span>}
        </button>
      </Tip>
    </span>
  );
}

export function MicButton({ box }: { readonly box: React.RefObject<HTMLTextAreaElement | null> }) {
  const d = useDictation();
  const prefs = usePrefs();
  /** The pointer rests on it: you may speak soon. */
  const soon = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const keys = prefs.voiceShortcut ? accelLabel(prefs.voiceShortcut) : undefined;
  if (d.kind !== 'off' && dictatingInto(box.current)) {
    // Send and what's beside it wait while you talk (dictation.module.css): the check has their place.
    return <VoiceKeys kind={d.kind} send={prefs.voiceSend} onStop={stopDictation} />;
  }
  return (
    <Tip label={`Speak instead of typing${keys ? ` · hold ${keys} to talk` : ''}`} {...(keys ? { keys } : {})}>
      <button
        type="button"
        className={s.mic}
        aria-label="Speak instead of typing"
        disabled={d.kind !== 'off'}
        onMouseDown={(e) => e.preventDefault()}
        onPointerEnter={() => (soon.current = setTimeout(warmDictation, 150))}
        onPointerLeave={() => clearTimeout(soon.current)}
        onClick={() => toggleDictation(box.current)}
      >
        <Icon name="mic" size={14} />
      </button>
    </Tip>
  );
}

/** Before the first time: who should write it down. */
function AskWriter() {
  const prefs = usePrefs();
  return (
    <div className={cx(s.error, s.ask)} role="group" aria-label="Who writes down what you say?">
      <Icon name="mic" size={12} />
      <span className={s.askText}>
        <b>Who writes down what you say?</b> With Claude, the sound goes to Anthropic{prefs.voiceMic ? ' and it uses the system microphone, not the one you picked' : ''}. {writerName(LOCAL_MODEL)} stays on {thisComputer()}, and knows {TINYASR_KNOWS}. Settings › Voice changes it later.
      </span>
      <Button onClick={() => pickWriter(LOCAL_MODEL)}>{writerName(LOCAL_MODEL)}</Button>
      <Button onClick={() => pickWriter('claude')}>Claude</Button>
      <Button variant="quiet" onClick={clearDictationError}>
        Not Now
      </Button>
    </div>
  );
}

/** What it asks (lib/dictation-question.ts, as the pill does): what became of what you said, or the language you speak. */
function Asks({ question }: { readonly question: Question }) {
  return (
    <div className={cx(s.error, s.ask)} role="group" aria-label={question.title} data-voice-keep="">
      {question.busy ? <span className={s.dots} aria-hidden="true"><i /><i /><i /></span> : <Icon name="mic" size={12} />}
      <span className={cx(s.askText, s.keptText)}>
        <b>{question.title}</b> {question.text}
      </span>
      {question.choices.map((c) => (
        <Button key={c.answer} {...(c.answer === 'drop' ? { variant: 'quiet' as const } : {})} onClick={() => answerDictation(c.answer)}>
          {c.label} {c.keys ? <kbd className={s.key}>{c.keys}</kbd> : null}
        </Button>
      ))}
    </div>
  );
}

/** A letter has come to rest (its last moves can't be seen). */
const RISEN_MS = 400;

/** The words as they come: letter by letter, each rising into the line. At rest (or said while you were away) they're plain text, right after `lead`, so they lie as the field's own do. */
function Letters({ lead, text, quick, allAt }: { readonly lead: string; readonly text: string; /** You're done speaking. */ readonly quick: boolean; /** Since when all of them show (performance.now). */ readonly allAt: RefObject<number | undefined> }) {
  const letters = useTyped(text, reduced(), quick);
  const born = useRef<ReadonlyMap<number, number>>(new Map());
  const [, look] = useState(0);
  const now = performance.now();
  born.current = new Map(letters.map((g) => [g.id, born.current.get(g.id) ?? now]));
  useEffect(() => {
    if (letters.map((g) => g.text).join('') !== text) allAt.current = undefined;
    else allAt.current ??= performance.now();
    // The last ones come to rest with nothing new said.
    const t = setTimeout(() => look((n) => n + 1), RISEN_MS);
    return () => clearTimeout(t);
  }, [letters, text, allAt]);
  const still = reduced();
  const runs = runsOf(letters, (g) => still || Boolean(g.still) || now - born.current.get(g.id)! >= RISEN_MS - 1, lead);
  return <>{runs.map((run) => (typeof run === 'string' ? run : <LetterWord key={run[0]!.id} pieces={run} />))}</>;
}
/** A word never breaks in its middle, and one that hasn't changed isn't drawn again. */
const LetterWord = memo(
  function LetterWord({ pieces }: { readonly pieces: readonly Piece[] }) {
    const space = /^\s/.test(pieces[0]!.text);
    return (
      <>
        {space ? pieces[0]!.text : null}
        <span className={s.unbroken}>
          {(space ? pieces.slice(1) : pieces).map((g) => (
            <span key={`${g.id}${g.rests ? '-rests' : ''}`} className={g.rests ? undefined : s.letter}>
              {g.text}
            </span>
          ))}
        </span>
      </>
    );
  },
  (a, b) => a.pieces.length === b.pieces.length && a.pieces.every((g, i) => g.id === b.pieces[i]!.id && g.text === b.pieces[i]!.text && g.rests === b.pieces[i]!.rests),
);

/** As tall as the field itself gets (Composer.tsx). */
const MOST = 256;

/** Its height follows what's in it, and what was in it stays while it closes. */
function Unfold({ children }: { readonly children: ReactNode }) {
  const inner = useRef<HTMLDivElement>(null);
  const [height, setHeight] = useState(0);
  const [kept, setKept] = useState<ReactNode>(null);
  const open = Boolean(children);
  const shown = children || kept;
  useEffect(() => {
    if (open) setKept(children);
  }, [children, open]);
  useLayoutEffect(() => {
    const el = inner.current;
    if (!open || !el) return setHeight(0);
    const fit = (): void => setHeight(el.offsetHeight);
    fit();
    const watch = new ResizeObserver(fit);
    watch.observe(el);
    return () => watch.disconnect();
  }, [open]);
  if (!shown) return null;
  return (
    <div
      className={cx(s.unfold, open && s.unfolded)}
      style={{ height }}
      inert={!open}
      onTransitionEnd={(e) => {
        if (!open && e.target === e.currentTarget && e.propertyName === 'height') setKept(null);
      }}
    >
      <div ref={inner}>{shown}</div>
    </div>
  );
}

/** In the box while it listens, writes, or gets its model ready; and what went wrong, over it. */
export function DictationStrip({ box }: { readonly box: React.RefObject<HTMLTextAreaElement | null> }) {
  const d = useDictation();
  const on = d.kind !== 'off' && dictatingInto(box.current);
  const landed = landedIn(box.current);
  const error = errorIn(box.current);
  const asking = askingIn(box.current);
  const question = asksIn(box.current) ? questionOf(d) : undefined;
  // The strings swing while it listens, and close into the outline as soon as you're done.
  const hears = on && d.kind !== 'writing';
  const [closing, setClosing] = useState(false);
  const closed = useCallback(() => setClosing(false), []);
  useEffect(() => {
    if (hears) setClosing(true);
  }, [hears]);
  const drawn = useItsWords(box, on || Boolean(landed));
  const around = box.current?.parentElement?.parentElement;
  return (
    <>
      <Unfold>
        {error ? (
          <div className={s.error} role="status">
            <Icon name="mic" size={12} />
            <span className={s.text}>{error}</span>
          </div>
        ) : asking ? (
          <AskWriter />
        ) : question ? (
          <Asks question={question} />
        ) : null}
      </Unfold>
      {(hears || closing) && around ? <HarpEdge box={around} levels={dictationWave} listening={hears} onClosed={closed} /> : null}
      {(on || landed) && drawn && box.current && around ? <Spoken key={dictationRun()} state={d} landed={landed} input={box.current} around={around} /> : null}
    </>
  );
}

/** Back in the chat, its box holds the other chat's words for one more frame: the words are drawn once it holds its own. */
function useItsWords(box: RefObject<HTMLTextAreaElement | null>, shown: boolean): boolean {
  const [ready, setReady] = useState(false);
  useLayoutEffect(() => {
    if (!shown) return setReady(false);
    if (box.current && holdsItsWords(box.current)) return setReady(true);
    const raf = requestAnimationFrame(() => setReady(true));
    return () => cancelAnimationFrame(raf);
  }, [shown, box]);
  return ready;
}

/** What the words so far are, in one text ('…' for a part that couldn't be written down). */
const textOf = (d: DictationState): string => (d.kind === 'listening' || d.kind === 'writing' ? joinPhrases(d.phrases.map((p) => p.text ?? (p.status === 'failed' ? '…' : ''))) : '');

/** The microphone gives nothing at all (unplugged, muted by the system): said, or you'd talk for nothing. */
export function useDeaf(listening: boolean): boolean {
  const [deaf, setDeaf] = useState(false);
  useEffect(() => {
    if (!listening) return setDeaf(false);
    let heardAt = performance.now();
    const t = setInterval(() => {
      const wave = dictationWave();
      const now = performance.now();
      if (wave.some((f) => f.level > 0 && now - f.at < 600)) heardAt = now;
      setDeaf(now - heardAt > 2_500);
    }, 500);
    return () => clearInterval(t);
  }, [listening]);
  return deaf;
}

/** The last letter has come to rest. */
const REST_MS = 440;
/** The buttons are back (dictation.module.css). */
const BACK_MS = 260;
/** The words give way to the field's own, the same in the same place. */
const HANDOVER_MS = 140;
/** The field takes its own height again. */
const SETTLE_MS = 260;

/** The field has its own height again: it glides there from the height the words had (they were sent, or let go). */
function settle(field: HTMLElement): void {
  const from = field.getBoundingClientRect().height;
  field.style.height = '';
  const to = field.getBoundingClientRect().height;
  if (!field.isConnected || reduced() || Math.abs(from - to) < 1) return;
  field.animate([{ height: `${from}px` }, { height: `${to}px` }], { duration: SETTLE_MS, easing: 'cubic-bezier(0.22, 1, 0.36, 1)' });
}

/** More than speaking adds at once: they were said while you were away, so it doesn't scroll through them. */
const FAR_PX = 72;

/** Your words, drawn exactly over the box's text field, which waits under them and grows with them. */
function Spoken({ state: d, landed, input, around }: { readonly state: DictationState; readonly landed: Landed | undefined; readonly input: HTMLTextAreaElement; readonly around: HTMLElement }) {
  const view = useRef<HTMLDivElement>(null);
  const end = useRef<HTMLSpanElement>(null);
  const caret = useRef<HTMLSpanElement>(null);
  const allAt = useRef<number | undefined>(undefined);
  const heldFrom = useRef(0);
  const [{ before: beforeIt, after: afterIt }] = useState(() => aroundWords(input));
  const rest = useRef<number | undefined>(undefined);
  const deaf = useDeaf(d.kind === 'listening');
  const before = landed?.before ?? beforeIt;
  const after = landed?.after ?? afterIt;
  const text = landed?.words ?? textOf(d);
  const speaking = d.kind === 'listening';
  // Once you're done, the end that moves only grows: all that's still to come is in it.
  const from = speaking ? movingFrom(text) : movingFrom(text, heldFrom.current);
  useEffect(() => {
    heldFrom.current = from;
  }, [from]);

  // The box is told: its field and its other buttons step back (dictation.module.css).
  useLayoutEffect(() => {
    const field = input.parentElement!;
    around.dataset.voice = '';
    field.dataset.voiceField = '';
    return () => {
      delete around.dataset.voice;
      // (Read while its height still glides, when it does.)
      settle(field);
      delete field.dataset.voiceField;
    };
  }, [input, around]);

  // The words are in the field: once the last letter rests here, the field shows them itself. Typing,
  // sending, moving the cursor or another chat's words in the box end it at once.
  useLayoutEffect(() => {
    if (!landed) return;
    around.dataset.voice = 'landing';
    const field = input.parentElement!;
    const done = (): void => doneLanding(landed);
    const since = performance.now();
    let handedAt: number | undefined;
    let raf = 0;
    const step = (now: number): void => {
      if (reduced() || input.value !== landed.value || input.selectionStart !== landed.caret || input.selectionEnd !== landed.caret) return done();
      if (handedAt !== undefined) {
        if (now - handedAt >= HANDOVER_MS) return done();
      } else if (allAt.current !== undefined && now - allAt.current >= REST_MS && now - since >= BACK_MS) {
        handedAt = now;
        delete field.dataset.voiceField;
        field.style.height = '';
        input.scrollTop = view.current!.scrollTop;
        view.current!.animate([{ opacity: 1 }, { opacity: 0 }], { duration: HANDOVER_MS, easing: 'ease', fill: 'forwards' });
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, [landed, input, around]);

  // The same place, type and width as the field's own text; the field grows as the words need.
  useLayoutEffect(() => {
    const el = view.current!;
    const words = el.firstElementChild as HTMLElement;
    const field = input.parentElement!;
    const its = getComputedStyle(input);
    // As tall as it was before you spoke, at least. The words going into it don't make it jump: it grows with the letters.
    rest.current ??= input.offsetHeight;
    const least = rest.current;
    const most = landed ? input.offsetHeight : MOST;
    Object.assign(el.style, { font: its.font, letterSpacing: its.letterSpacing, padding: its.padding, lineHeight: its.lineHeight });
    const fit = (first = false): void => {
      // Handed over: the field has its own height again.
      if (field.dataset.voiceField === undefined) return;
      el.style.top = `${field.offsetTop}px`;
      const need = words.offsetHeight + parseFloat(its.paddingTop) + parseFloat(its.paddingBottom);
      const height = Math.min(most, Math.max(least, need));
      // Back in a chat with words already: the field has their height at once, it doesn't grow to it.
      const there = first && !landed;
      if (there) {
        // Nor does it finish closing from a moment ago (settle).
        for (const a of field.getAnimations()) a.cancel();
        field.style.transition = 'none';
      }
      field.style.height = `${height}px`;
      if (there) {
        void field.offsetHeight;
        field.style.transition = '';
      }
      el.style.height = `${height}px`;
      // By the words' own height: letters still rising reach below it, and the text would shake.
      const top = Math.max(0, need - height);
      const far = top - el.scrollTop > FAR_PX;
      el.scrollTo({ top, behavior: far || there || reduced() ? 'auto' : 'smooth' });
    };
    fit(true);
    const watch = new ResizeObserver(() => fit());
    watch.observe(words);
    // What's over the field (a question, an error) closes meanwhile: the words go with the field.
    watch.observe(around);
    return () => watch.disconnect();
  }, [input, around, landed]);

  // The cursor glides after the last letter; to a new line it goes at once.
  useEffect(() => {
    let raf = 0;
    let at: { x: number; y: number } | undefined;
    let last = performance.now();
    const step = (now: number): void => {
      const dt = Math.min(64, now - last);
      last = now;
      if (end.current && caret.current) {
        const to = { x: end.current.offsetLeft, y: end.current.offsetTop };
        at = !at || at.y !== to.y || reduced() ? to : { x: at.x + (to.x - at.x) * (1 - Math.exp(-dt / 26)), y: to.y };
        caret.current.style.transform = `translate3d(${at.x.toFixed(2)}px, ${at.y}px, 0)`;
      }
      raf = requestAnimationFrame(step);
    };
    raf = requestAnimationFrame(step);
    return () => cancelAnimationFrame(raf);
  }, []);

  const hint = deaf ? 'No sound from the microphone. Is it on?' : d.kind === 'getting' ? gettingLine(d) : d.kind === 'writing' ? (d.getting ? gettingLine(d.getting) : 'Writing it down…') : 'Listening…';
  return (
    <div ref={view} className={cx(s.spoken, landed && s.landed)} role="status">
      <div className={s.words}>
        <Letters lead={`${before}${before && text && !/\s$/.test(before) ? ' ' : ''}${text.slice(0, from)}`} text={text.slice(from)} quick={!speaking} allAt={allAt} />
        <span ref={end} className={s.end} />
        <span ref={caret} className={s.caret} aria-hidden="true" />
        {!text || deaf ? <span key={hint} className={cx(s.hint, deaf && s.deaf, d.kind === 'getting' && s.late)}>{hint}</span> : null}
        {after ? <span className={s.after}>{after}</span> : null}
      </div>
    </div>
  );
}
