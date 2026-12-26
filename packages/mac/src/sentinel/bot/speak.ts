import { useEffect, useMemo, useRef, useState } from 'react';
import { useApp } from '../../lib/beluga.js';
import { nextToSay, whoSpeaks } from './spoken.js';

/**
 * A sentinel that speaks up (docs/sentinel-bots.md, bot.voice): the start of what it writes in its
 * own chat, by itself or as an answer to you, read aloud with this computer's own voice. Only what
 * is new while the window is open, one at a time, and never under Do Not Disturb.
 */

/** A voice that never says it ended is let go after this. */
const GIVE_UP_MS = 45_000;

/** Says it with this computer's voice → stop. */
function say(words: string, done: () => void): () => void {
  const voice = window.speechSynthesis;
  let over = false;
  const end = (): void => {
    if (over) return;
    over = true;
    window.clearTimeout(timer);
    done();
  };
  const timer = window.setTimeout(() => {
    voice.cancel();
    end();
  }, GIVE_UP_MS);
  const line = new SpeechSynthesisUtterance(words);
  line.onend = end;
  line.onerror = end;
  voice.speak(line);
  return () => {
    over = true;
    window.clearTimeout(timer);
    voice.cancel();
  };
}

/** It says its name once, as you turn its voice on: so you know who speaks. */
export function sayHi(name: string): void {
  if ('speechSynthesis' in window) say(`Hi, I’m ${name}.`, () => undefined);
}

/** Mounted once, in the app's own window: sentinels with a voice say what is new. */
export function useSpeaksUp(): void {
  const who = useApp(whoSpeaks);
  // From the moment it may speak: turned on, or quiet over, it never reads what came before.
  const since = useMemo(() => (who ? Date.now() : Number.POSITIVE_INFINITY), [who]);
  const said = useRef(new Set<string>());
  const [turn, setTurn] = useState(0);
  const speaking = useRef(false);
  const next = useApp(
    (st) => (who && !speaking.current ? nextToSay(st, said.current, since, Date.now()) : undefined),
    (a, b) => a?.id === b?.id,
  );
  const stop = useRef<(() => void) | undefined>(undefined);
  useEffect(() => {
    if (!next || speaking.current || !('speechSynthesis' in window)) return;
    said.current.add(next.id);
    speaking.current = true;
    stop.current = say(next.words, () => {
      speaking.current = false;
      stop.current = undefined;
      // Looked at again: what came while it spoke is next.
      setTurn((n) => n + 1);
    });
  }, [next, turn]);
  // Quiet, turned off or the window gone: it stops in the middle.
  useEffect(
    () => () => {
      stop.current?.();
      stop.current = undefined;
      speaking.current = false;
    },
    [who],
  );
}
