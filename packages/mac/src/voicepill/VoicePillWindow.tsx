import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { connect, inApp } from '../lib/boot.js';
import { HOLD_MS } from '../lib/dictation-model.js';
import { cancelDictation, dictateThrough, dictateTo, dictationWave, type DictationState, finishDictation, getDictation, gettingLine, startDictation, stopDictation, useDictation } from '../lib/dictation.js';
import { usePrefs } from '../lib/prefs.js';
import { VoicePill } from '../voice/VoicePill.js';
import { PillShape, TAB } from './PillShape.js';
import { Teleprompter } from './Teleprompter.js';
import s from './voicepill.module.css';

/**
 * Speaking into any app (BLG-1780): the talk shortcut shows this pill over what you're doing, with
 * your last words gliding by in it (Teleprompter.tsx). Hold and talk, let go; or tap, talk, then Return or the
 * shortcut again. Esc stops it and asks: copy what you said, or let it go. The words go where you were typing (src-tauri/src/voice_pill.rs pastes them), or wait on
 * the clipboard when they can't.
 *
 * It listens itself, in its own window: Beluga's window may be hidden, and nothing about your
 * voice has to cross windows to be drawn. Mouse clicks pass through it (but not while it asks), and it never takes the keyboard.
 */

type Key = 'down' | 'up' | 'escape' | 'enter';
type Pasted = 'pasted' | 'unsure' | 'copied';
/** How long the last word on it stays. */
const SAYS_MS = { pasted: 700, unsure: 2_600, copied: 2_600, error: 3_200 } as const;
/** The pill's way out (voicepill.module.css). */
const LEAVES_MS = 320;
/** Beluga stays connected this long after, for the next time. */
const CONNECTED_MS = 10 * 60_000;

const native = async <T,>(command: string, args?: Record<string, unknown>): Promise<T> => (await import('@tauri-apps/api/core')).invoke<T>(command, args);

let link: Promise<SocketClient> | undefined;
let unlink: ReturnType<typeof setTimeout> | undefined;
function reach(): Promise<SocketClient> {
  clearTimeout(unlink);
  unlink = setTimeout(() => {
    void link?.then((c) => c.close()).catch(() => undefined);
    link = undefined;
  }, CONNECTED_MS);
  link ??= connect({}).then(
    (c) => {
      c.onClose(() => (link = undefined));
      dictateThrough(c);
      return c;
    },
    (e: unknown) => {
      link = undefined;
      throw e;
    },
  );
  return link;
}

const wordsOf = (d: DictationState): string => (d.kind === 'listening' || d.kind === 'writing' ? d.phrases.map((p) => p.text ?? '').join(' ').trim() : '');

export function VoicePillWindow() {
  const d = useDictation();
  const [said, setSaid] = useState<{ readonly kind: Pasted | 'error'; readonly text: string } | undefined>();
  const [there, setThere] = useState(false);
  const downAt = useRef(0);
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);

  /** Esc stopped it: with nothing to ask about, it leaves. */
  const stopping = useRef(false);

  /** Its last word, then away. */
  const leave = (after: number): void => {
    clearTimeout(leaving.current);
    leaving.current = setTimeout(() => {
      setThere(false);
      leaving.current = setTimeout(() => {
        setSaid(undefined);
        if (getDictation().kind === 'off') void native('voice_pill_hide');
      }, LEAVES_MS);
    }, after);
  };

  const copy = (): void => {
    const now = getDictation();
    if (now.kind !== 'kept') return;
    stopping.current = false;
    cancelDictation();
    void native('voice_pill_copy', { text: now.words }).then(
      () => {
        setSaid({ kind: 'copied', text: 'Copied' });
        leave(1_100);
      },
      () => {
        setSaid({ kind: 'error', text: 'Couldn’t copy that' });
        leave(SAYS_MS.error);
      },
    );
  };
  const drop = (): void => {
    cancelDictation();
    leave(0);
  };

  useEffect(() => {
    if (!inApp()) return;
    dictateTo((words) => {
      void native<Pasted>('voice_pill_paste', { text: words }).then(
        (how) => {
          setSaid({ kind: how, text: how === 'pasted' ? words : how === 'unsure' ? 'Not there? It’s on the clipboard' : 'On the clipboard' });
          leave(SAYS_MS[how]);
        },
        () => {
          setSaid({ kind: 'error', text: 'Couldn’t put it there or on the clipboard' });
          leave(SAYS_MS.error);
        },
      );
    });
    const key = (k: Key): void => {
      const now = getDictation();
      if (k === 'escape') {
        stopping.current = true;
        stopDictation();
        if (getDictation().kind === 'off') leave(0);
        return;
      }
      if (k === 'enter') {
        downAt.current = 0;
        if (now.kind === 'kept') return copy();
        if (now.kind === 'listening') void finishDictation({ send: false });
        return;
      }
      if (k === 'down') {
        if (now.kind === 'listening') {
          downAt.current = 0;
          return void finishDictation({ send: false });
        }
        if (now.kind === 'writing' || now.kind === 'kept') return;
        if (now.kind === 'getting') {
          cancelDictation();
          return leave(0);
        }
        downAt.current = Date.now();
        stopping.current = false;
        clearTimeout(leaving.current);
        setSaid(undefined);
        setThere(true);
        return void startDictation(undefined, reach());
      }
      const held = downAt.current > 0 && Date.now() - downAt.current >= HOLD_MS;
      downAt.current = 0;
      if (!held) return;
      if (now.kind === 'listening') void finishDictation({ send: false });
      else if (now.kind === 'getting') {
        cancelDictation();
        leave(0);
      }
    };
    let off: (() => void) | undefined;
    let gone = false;
    void import('@tauri-apps/api/event').then(async ({ listen }) => {
      off = await listen<Key>('voice-pill-key', ({ payload }) => key(payload), { target: 'voice-pill' });
      if (gone) return off();
      // The press that made this window came before it could hear it.
      const first = await native<Key | null>('voice_pill_ready');
      if (first) key(first);
    });
    return () => {
      gone = true;
      off?.();
    };
  }, []);

  // Return is the pill's only while it listens or asks: the app you're in has it back at once. Clicks reach it while it asks.
  const asks = d.kind === 'kept';
  const listening = d.kind === 'listening';
  useEffect(() => {
    if (!inApp()) return;
    const say = (): void => void native('voice_pill_listening', { on: listening || asks, asks }).catch(() => undefined);
    say();
    // Said again while it listens: the keyboard gets Return back by itself when this page stops saying so.
    const t = listening ? setInterval(say, 60_000) : undefined;
    return () => clearInterval(t);
  }, [listening, asks]);

  // Stopped, and there was nothing to ask about.
  useEffect(() => {
    if (d.kind !== 'off' || !stopping.current) return;
    stopping.current = false;
    leave(0);
  }, [d.kind]);

  // What went wrong shows on it, then it leaves.
  const error = d.kind === 'off' ? d.error : undefined;
  useEffect(() => {
    if (!error) return;
    setSaid({ kind: 'error', text: error });
    leave(SAYS_MS.error);
  }, [error]);

  return <PillView state={d} there={there} said={said} onCopy={copy} onDrop={drop} />;
}

/** The words drift away when you've been quiet this long, and come back with the next one. */
const QUIET_MS = 2_600;
/** Its size: a round mark, the bars alone, or the bars in a tab on one line of words (PillShape.tsx). */
const ROUND = 36;
const BARS = { width: TAB, height: 30 };
const OPEN = 54;
/** Narrower than this it stays one plain shape: shoulders this small are only bumps. */
const SHOULDERS = TAB + 56;
/** The room beside the words, and before what it says at the end (after its mark). */
const SIDES = 40;
const MARK = 58;
/** The card that asks, and how long it waits for you: esc meant to let go. */
const CARD = 348;
const ASKS_MS = 12_000;

interface PillProps {
  readonly state: DictationState;
  readonly there: boolean;
  readonly said?: { readonly kind: Pasted | 'error'; readonly text: string } | undefined;
  readonly onCopy: () => void;
  readonly onDrop: () => void;
}

/** The pill, from what's going on: never larger than what it says. */
export function PillView({ state: d, there, said, onCopy, onDrop }: PillProps) {
  const prefs = usePrefs();
  const words = prefs.voicePillWords ? wordsOf(d) : '';
  const [resting, setResting] = useState(false);
  useEffect(() => {
    setResting(false);
    if (!words) return;
    const t = setTimeout(() => setResting(true), QUIET_MS);
    return () => clearTimeout(t);
  }, [words]);
  const news = said && said.kind !== 'pasted' ? said.text : d.kind === 'getting' && d.progress > 0 ? gettingLine(d) : '';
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
  return (
    <div className={cx(s.stage, there && s.there, Boolean(said) && s.done, open && s.open, asks && s.asks)} role="status">
      <div className={s.shell} style={{ width, height }}>
        <PillShape shoulders={open && !said && width >= SHOULDERS} />
        <div className={s.inside}>
        <div className={s.lead}>
          <VoicePill levels={dictationWave} listening={d.kind === 'listening'} className={s.bars} />
          <span className={s.mark} aria-hidden="true">
            <Icon name={said?.kind === 'error' ? 'alert' : said?.kind === 'unsure' || said?.kind === 'copied' ? 'copy' : 'check'} size={16} />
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
