import { type KeyboardEvent, type MouseEvent, type PointerEvent, type ReactNode, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { selectWholeOnDoubleClick } from '../../lib/select-whole.js';
import { cx } from '../ui.js';
import { useCopied } from './CodeBlock.js';
import c from './copy-code.module.css';

/** Where the pill floats: centered on a line of the code, above it (below at the window's top). */
interface Place {
  readonly x: number;
  readonly y: number;
  readonly below: boolean;
}

/** Half the pill's widest, plus a margin: closer to the window's edge than this, it moves in. */
const EDGE = 60;
/** Room the pill needs above the code. */
const ROOM = 36;
/** How long the pill takes to fade out (copy-code.module.css: --dur-fast). */
const FADE_MS = 140;

/** The pill's place: over the first line of the code (it can wrap), so it never covers the code; under the last at the window's top. */
function placeOn(el: HTMLElement): Place | undefined {
  const lines = [...el.getClientRects()].filter((r) => r.width > 0);
  const first = lines[0];
  const last = lines.at(-1);
  if (!first || !last) return undefined;
  const below = first.top < ROOM;
  const line = below ? last : first;
  const x = Math.min(Math.max(line.left + line.width / 2, EDGE), window.innerWidth - EDGE);
  return { x: Math.round(x), y: Math.round(below ? line.bottom : line.top), below };
}

/** Whether the pointer just selected some of this code: that drag is a selection, not a click. */
function selectedIn(el: HTMLElement): boolean {
  const sel = window.getSelection();
  return !!sel && !sel.isCollapsed && sel.containsNode(el, true);
}

/**
 * Inline code you copy with a click: a small "Copy" pill floats over it the moment the pointer is
 * there, and turns into "Copied". The pill is drawn over the window, so the words never move and
 * nothing cuts it off. Code inside a link or a button stays plain: the click there is theirs.
 */
export function CopyCode({ text, className, children }: { readonly text: string; readonly className?: string | undefined; readonly children: ReactNode }) {
  const ref = useRef<HTMLElement>(null);
  const [inside, setInside] = useState(false);
  const [place, setPlace] = useState<Place>();
  const [over, setOver] = useState(false);
  const [copied, copy, failed] = useCopied();
  const shown = over || copied || failed;

  useLayoutEffect(() => setInside(!!ref.current?.parentElement?.closest('a, button, [role="button"], summary')), []);

  // Gone once it has faded.
  useEffect(() => {
    if (shown || !place) return;
    const timer = setTimeout(() => setPlace(undefined), FADE_MS);
    return () => clearTimeout(timer);
  }, [shown, place]);

  // The words scrolled from under it: away at once, back with the pointer's next move.
  const floating = !!place;
  useEffect(() => {
    if (!floating) return;
    const away = (): void => (setOver(false), setPlace(undefined));
    window.addEventListener('scroll', away, { capture: true, passive: true });
    window.addEventListener('resize', away);
    return () => {
      window.removeEventListener('scroll', away, { capture: true });
      window.removeEventListener('resize', away);
    };
  }, [floating]);

  if (inside) return <code ref={ref} className={className} onDoubleClick={selectWholeOnDoubleClick}>{children}</code>;

  const show = (el: HTMLElement): void => {
    const next = placeOn(el);
    setOver(!!next);
    setPlace((was) => (was && next && was.x === next.x && was.y === next.y ? was : next));
  };
  const onPointerMove = (e: PointerEvent<HTMLElement>): void => {
    // A finger has no hover, and a held button is a selection being made.
    if (e.pointerType !== 'touch' && !e.buttons) show(e.currentTarget);
  };
  const onClick = (e: MouseEvent<HTMLElement>): void => {
    // A table's row opens on a click: this one is the code's.
    e.stopPropagation();
    // The second click of a double click selects the code; the first one copied it.
    if (e.detail > 1 || selectedIn(e.currentTarget)) return;
    setPlace(placeOn(e.currentTarget));
    copy(text);
  };
  const onKeyDown = (e: KeyboardEvent<HTMLElement>): void => {
    if (e.key !== 'Enter' && e.key !== ' ') return;
    e.preventDefault();
    e.stopPropagation();
    show(e.currentTarget);
    copy(text);
  };

  return (
    <>
      <code
        ref={ref}
        className={cx(className, c.code)}
        data-copied={copied || undefined}
        role="button"
        tabIndex={0}
        aria-description="Copies this code"
        onPointerMove={onPointerMove}
        onPointerLeave={() => setOver(false)}
        onFocus={(e) => e.currentTarget.matches(':focus-visible') && show(e.currentTarget)}
        onBlur={() => setOver(false)}
        onClick={onClick}
        onKeyDown={onKeyDown}
        onDoubleClick={selectWholeOnDoubleClick}
      >
        {children}
      </code>
      {place
        ? createPortal(
            <span className={c.at} style={{ left: place.x, top: place.y }} data-below={place.below || undefined}>
              <span className={c.pill} data-state={copied ? 'copied' : failed ? 'failed' : 'idle'} data-out={!shown || undefined} role="status">
                <svg className={c.icon} viewBox="0 0 16 16" width={12} height={12} aria-hidden="true">
                  <path className={c.sheets} d="M5.5 5.5h7v7h-7z M3.5 10.5v-7h7" />
                  <path className={c.check} d="M3.5 8.5l3 3 6-7" pathLength={1} />
                </svg>
                {failed ? 'Couldn’t copy' : copied ? 'Copied' : 'Copy'}
              </span>
            </span>,
            document.body,
          )
        : null}
    </>
  );
}
