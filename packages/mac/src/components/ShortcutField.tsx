import * as Popover from '@radix-ui/react-popover';
import { useEffect, useRef, useState } from 'react';
import { type KeyOwner, ownersOf, takeFrom } from '../lib/shortcut-owners.js';
import { setRecording } from '../lib/shortcuts.js';
import { accelOfChord, chordLabel, chordOf, chordOfAccel, chordParts, heldModifiers, isModifierOnly, type KeyPress, refusal, TALK_ID } from '../lib/shortcuts-model.js';
import { Icon } from './Icon.js';
import { KeyCaps } from './KeyCaps.js';
import caps from './keycaps.module.css';
import s from './shortcut-field.module.css';
import { Button, cx } from './ui.js';

/** The new keys stay in view this long before the panel closes. */
const DONE_MS = 650;

interface ShortcutFieldProps {
  /** Who has it (lib/shortcut-owners.ts): it never clashes with itself. */
  readonly id: string;
  /** What it's for, for a screen reader. */
  readonly label: string;
  /** As an accelerator; '' : none. */
  readonly value: string;
  /** Its keys out of the box. */
  readonly usual?: string;
  readonly onChange: (accel: string) => void;
}

/**
 * A shortcut that works in the whole computer, and changing it: click it, and a panel shows your
 * keyboard's modifiers, each lit while you hold it. Keys that can't be used say why and it goes on
 * listening; keys something else has can be taken from there.
 */
export function ShortcutField({ id, label, value, usual, onChange }: ShortcutFieldProps) {
  const [open, setOpen] = useState(false);
  const chord = value ? chordOfAccel(value) : undefined;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Popover.Trigger asChild>
        <button type="button" className={cx(s.field, open && s.on, !chord && s.none)} aria-label={`${label}: ${chord ? chordLabel(chord) : 'no shortcut'}. Change`}>
          {chord ? <KeyCaps parts={chordParts(chord)} /> : <span>Add shortcut</span>}
          <Icon name={chord ? 'pencil' : 'plus'} size={11} />
        </button>
      </Popover.Trigger>
      <Popover.Portal>
        <Popover.Content className={s.panel} side="bottom" align="end" sideOffset={6} collisionPadding={12} aria-label={`New keys for ${label}`} onOpenAutoFocus={(e) => e.preventDefault()}>
          <Recorder id={id} chord={chord} usual={usual} onChange={onChange} onClose={() => setOpen(false)} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}

type Clash = { readonly chord: string; readonly owners: readonly KeyOwner[] };

function Recorder({ id, chord, usual, onChange, onClose }: { readonly id: string; readonly chord: string | undefined; readonly usual: string | undefined; readonly onChange: (accel: string) => void; readonly onClose: () => void }) {
  const [held, setHeld] = useState<KeyPress | undefined>();
  const [problem, setProblem] = useState<{ readonly text: string; readonly n: number } | undefined>();
  const [clash, setClash] = useState<Clash | undefined>();
  const [done, setDone] = useState<string | undefined>();

  // Nothing in Beluga runs on the keys you press here, and what holds them for the whole computer lets go.
  useEffect(() => {
    setRecording(true);
    return () => setRecording(false);
  }, []);
  useEffect(() => {
    if (!done) return;
    const t = setTimeout(onClose, DONE_MS);
    return () => clearTimeout(t);
  }, [done]);

  const use = (next: string): void => {
    onChange(accelOfChord(next) ?? '');
    setClash(undefined);
    setProblem(undefined);
    setDone(next);
  };
  const take = (c: Clash): void => {
    takeFrom(c.owners, c.chord);
    use(c.chord);
  };
  const clear = (): void => {
    onChange('');
    onClose();
  };
  const press = (e: KeyboardEvent): void => {
    e.preventDefault();
    e.stopPropagation();
    if (done || e.repeat) return;
    const bare = !e.metaKey && !e.ctrlKey && !e.altKey && !e.shiftKey;
    if (bare && e.key === 'Escape') return clash ? setClash(undefined) : onClose();
    if (bare && e.key === 'Enter' && clash) return take(clash);
    if (bare && (e.key === 'Backspace' || e.key === 'Delete')) return clear();
    setHeld(e);
    if (isModifierOnly(e)) return;
    const next = chordOf(e);
    if (!next) return;
    setClash(undefined);
    // Held for the whole computer like the talk shortcut: the same keys can't be had.
    const why = refusal(TALK_ID, next) ?? (accelOfChord(next) ? undefined : 'That key can’t be used in other apps');
    if (why) return setProblem((p) => ({ text: why, n: (p?.n ?? 0) + 1 }));
    setProblem(undefined);
    const owners = ownersOf(id, next);
    if (owners.length) return setClash({ chord: next, owners });
    use(next);
  };
  const latest = useRef(press);
  latest.current = press;
  useEffect(() => {
    const down = (e: KeyboardEvent): void => latest.current(e);
    const up = (e: KeyboardEvent): void => {
      e.preventDefault();
      setHeld(e);
    };
    window.addEventListener('keydown', down, true);
    window.addEventListener('keyup', up, true);
    window.addEventListener('blur', onClose);
    return () => {
      window.removeEventListener('keydown', down, true);
      window.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', onClose);
    };
  }, []);

  const shown = done ?? clash?.chord;
  const usualChord = usual ? chordOfAccel(usual) : undefined;
  return (
    <>
      <div key={problem?.n ?? 0} className={cx(s.keys, problem && s.shake, done && s.done)}>
        {shown ? (
          <KeyCaps large parts={chordParts(shown)} />
        ) : (
          <span className={cx(caps.caps, caps.large)}>
            {heldModifiers(held).map((m) => (
              <kbd key={m.cap} className={cx(caps.cap, [...m.cap].length > 1 && caps.word, s.modifier, m.held && s.held)}>
                {m.cap}
              </kbd>
            ))}
            <span className={s.slot} aria-hidden="true" />
          </span>
        )}
      </div>
      <p className={cx(s.says, problem && s.bad)} role="status">
        {done ? (
          <>
            <Icon name="check" size={12} /> Saved
          </>
        ) : clash ? (
          <>
            {chordLabel(clash.chord)} is <b>{clash.owners.map((o) => o.label.replace(/…$/, '')).join(' and ')}</b>. Use it here instead?
          </>
        ) : (
          (problem?.text ?? 'Hold one or more of these and press a key')
        )}
      </p>
      <div className={s.foot}>
        {clash ? (
          <>
            <Button size="small" variant="quiet" onClick={() => setClash(undefined)}>
              Pick Another
            </Button>
            <Button size="small" variant="primary" onClick={() => take(clash)}>
              Use Here
            </Button>
          </>
        ) : (
          <>
            {chord ? (
              <Button size="small" variant="quiet" onClick={clear}>
                Remove <kbd className={s.hint}>⌫</kbd>
              </Button>
            ) : null}
            {usualChord && usualChord !== chord ? (
              <Button size="small" variant="quiet" onClick={() => use(usualChord)}>
                {`Back to ${chordLabel(usualChord)}`}
              </Button>
            ) : null}
            <span className={s.gap} />
            <Button size="small" variant="quiet" onClick={onClose}>
              Cancel <kbd className={s.hint}>esc</kbd>
            </Button>
          </>
        )}
      </div>
    </>
  );
}
