import { type CSSProperties, useCallback, useEffect, useState } from 'react';
import { useDeaf, VoiceKeys } from '../chat/Dictation.js';
import { cancelDictation, dictationWave, useDictation, wordsSoFar } from '../lib/dictation.js';
import { HarpEdge } from '../voice/HarpEdge.js';
import type { VoiceSpot } from './page-powers.js';
import s from './plugins.module.css';

/**
 * You speak into a page's box: it listens as Beluga's message box does, with the strings on its top
 * edge, esc and the check. The window draws them over the page, so a page can't hide that it listens.
 */
export function PageVoice({ spot }: { readonly spot: VoiceSpot }) {
  const { kind } = useDictation();
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const words = wordsSoFar();
  const deaf = useDeaf(kind === 'listening');
  const hears = kind === 'listening' || kind === 'getting';
  const [strings, setStrings] = useState(true);
  const closed = useCallback(() => setStrings(false), []);
  useEffect(() => {
    if (hears) setStrings(true);
  }, [hears]);
  const { rect } = spot;
  if (!rect) return null;
  return (
    <div ref={setBox} className={s.voiceAt} style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height, borderRadius: spot.radius } as CSSProperties} data-page-voice={kind}>
      {box && strings ? <HarpEdge box={box} levels={dictationWave} listening={hears} onClosed={closed} /> : null}
      <span className={s.voiceKeys}>
        {deaf ? <span className={s.voiceDeaf}>No sound from the microphone. Is it on?</span> : kind === 'listening' && !words ? <span className={s.voiceHint}>Listening…</span> : words && !spot.live ? <span className={s.voiceWords}>{words}</span> : null}
        <VoiceKeys kind={kind} onStop={cancelDictation} />
      </span>
    </div>
  );
}
