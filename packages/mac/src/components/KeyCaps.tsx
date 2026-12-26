import { cx } from './ui.js';
import s from './keycaps.module.css';

/** A shortcut as the keys you press, one cap each (lib/shortcuts-model.ts chordParts). `large`: while you record one. */
export function KeyCaps({ parts, large }: { readonly parts: readonly string[]; readonly large?: boolean }) {
  return (
    <span className={cx(s.caps, large && s.large)}>
      {parts.map((p) => (
        <kbd key={p} className={cx(s.cap, [...p].length > 1 && s.word)}>
          {p}
        </kbd>
      ))}
    </span>
  );
}
