import { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useFollowedInPage } from '../lib/dictation-away.js';
import { usePrefs } from '../lib/prefs.js';
import { pillLift } from './pill-look.js';
import { type Said, PillView } from './PillView.js';
import { SAYS_MS, LEAVES_MS } from './pill-times.js';
import { useFollowed } from './use-followed.js';
import s from './page-pill.module.css';

const nothing = (): void => undefined;
const OFF = { kind: 'off' } as const;

/** In a browser, the pill in the page itself, while you're on another page than the chat you're dictating in (BLG-1833). */
export function PagePill() {
  const look = usePrefs().voiceLook;
  const told = useFollowedInPage();
  const { state, levels, hear } = useFollowed();
  const [shown, setShown] = useState(false);
  const [there, setThere] = useState(false);
  const [said, setSaid] = useState<Said | undefined>();
  const leaving = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => {
    if (!told) return;
    hear(told);
    clearTimeout(leaving.current);
    if (told.state) {
      setSaid(undefined);
      setShown(true);
      setThere(true);
      return;
    }
    setSaid(told.said);
    leaving.current = setTimeout(
      () => {
        setThere(false);
        leaving.current = setTimeout(() => setShown(false), LEAVES_MS);
      },
      told.said ? SAYS_MS[told.said.kind] : 0,
    );
  }, [told, hear]);
  useEffect(() => () => clearTimeout(leaving.current), []);
  if (!shown) return null;
  return createPortal(
    <div className={s.over} style={{ [look.side]: `${pillLift(look) * 100}%` }}>
      <PillView state={state ?? OFF} levels={levels} there={there} said={said} boxed onCopy={nothing} onDrop={nothing} />
    </div>,
    document.body,
  );
}
