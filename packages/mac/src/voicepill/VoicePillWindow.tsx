import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { useEffect, useRef, useState } from 'react';
import { Icon } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { connect, inApp } from '../lib/boot.js';
import { accelLabel, HOLD_MS } from '../lib/dictation-model.js';
import { cancelDictation, dictateThrough, dictateTo, dictationWave, type DictationState, finishDictation, getDictation, gettingLine, startDictation, useDictation } from '../lib/dictation.js';
import { getPrefs, setPrefs, usePrefs } from '../lib/prefs.js';
import { VoicePill } from '../voice/VoicePill.js';
import { Teleprompter } from './Teleprompter.js';
import s from './voicepill.module.css';

/**
 * Speaking into any app (BLG-1780): the talk shortcut shows this pill over what you're doing, with
 * and opens to hold your last words, gliding by in it (Teleprompter.tsx). Hold and talk, let go; or tap, talk, tap again. Esc throws
 * it away. The words go where you were typing (src-tauri/src/voice_pill.rs pastes them), or wait on
 * the clipboard when they can't.
 *
 * It listens itself, in its own window: Beluga's window may be hidden, and nothing about your
 * voice has to cross windows to be drawn. Mouse clicks pass through it, and it never takes the keyboard.
 */

type Key = 'down' | 'up' | 'escape';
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

  useEffect(() => {
    if (!inApp()) return;
    dictateTo((words) => {
      void native<Pasted>('voice_pill_paste', { text: words }).then(
        (how) => {
          setSaid({ kind: how, text: how === 'pasted' ? words : how === 'unsure' ? 'Not there? It’s on the clipboard too' : 'Copied. Paste it where you want it' });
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
        cancelDictation();
        return leave(0);
      }
      if (k === 'down') {
        if (now.kind === 'listening') {
          downAt.current = 0;
          return void finishDictation({ send: false });
        }
        if (now.kind === 'writing') return;
        if (now.kind === 'getting') {
          cancelDictation();
          return leave(0);
        }
        downAt.current = Date.now();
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
      off = await listen<Key>('voice-pill-key', ({ payload }) => key(payload));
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

  // What went wrong shows on it, then it leaves.
  const error = d.kind === 'off' ? d.error : undefined;
  useEffect(() => {
    if (!error) return;
    setSaid({ kind: 'error', text: error });
    leave(SAYS_MS.error);
  }, [error]);

  return <PillView state={d} there={there} said={said} />;
}

/** The words drift away when you've been quiet this long, and come back with the next one. */
const QUIET_MS = 2_600;
/** How to end it is said the first few times only. */
const HINTS = 3;

/** The pill and the words under it, from what's going on. */
export function PillView({ state: d, there, said }: { readonly state: DictationState; readonly there: boolean; readonly said?: { readonly kind: Pasted | 'error'; readonly text: string } | undefined }) {
  const prefs = usePrefs();
  const words = prefs.voicePillWords ? wordsOf(d) : '';
  const [resting, setResting] = useState(false);
  useEffect(() => {
    setResting(false);
    if (!words) return;
    const t = setTimeout(() => setResting(true), QUIET_MS);
    return () => clearTimeout(t);
  }, [words]);
  // Counted when it's over, so it stays while it shows.
  useEffect(() => {
    if (there) return () => setPrefs({ voicePillHints: Math.min(HINTS, getPrefs().voicePillHints + 1) });
    return undefined;
  }, [there]);
  const hint = d.kind === 'listening' && !words && prefs.voicePillHints < HINTS ? `${accelLabel(prefs.voiceShortcut)} again to write it · esc to cancel` : '';
  const news = said && said.kind !== 'pasted' ? said.text : d.kind === 'getting' && d.progress > 0 ? gettingLine(d) : hint;
  // What leaves keeps its text while it fades.
  const kept = useRef({ words: '', news: '' });
  if (words) kept.current.words = words;
  if (!there && !words) kept.current.words = '';
  if (news) kept.current.news = news;
  const talking = Boolean(words) && !resting && !news;
  return (
    <div className={cx(s.stage, there && s.there, Boolean(said) && s.done, (talking || Boolean(news)) && s.open)} role="status">
      <div className={s.shell}>
        <VoicePill levels={dictationWave} listening={d.kind === 'listening'} className={s.bars} />
        <span className={s.mark} aria-hidden="true">
          <Icon name={said?.kind === 'error' ? 'alert' : said?.kind === 'unsure' || said?.kind === 'copied' ? 'copy' : 'check'} size={16} />
        </span>
        <div className={s.under}>
          <Teleprompter key={`w${there}`} text={kept.current.words} away={!talking} />
          <Teleprompter text={kept.current.news} quiet away={!news} />
        </div>
      </div>
    </div>
  );
}
