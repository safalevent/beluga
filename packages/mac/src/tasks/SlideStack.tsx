import { Component, type ReactNode, type Ref } from 'react';
import { type AnimationPlaybackControls, type Transition, animate } from 'motion/react';

/** Where each child sits: its layout top plus how far it's still sliding. */
type Tops = Map<string, number>;

interface Props {
  readonly className?: string;
  /** The stack's element, for whoever needs it (the board measures its columns). */
  readonly stackRef: Ref<HTMLDivElement>;
  readonly transition: Transition;
  /** No slides (reduced motion): everything just moves. */
  readonly still: boolean;
  readonly children: ReactNode;
}

/** A child's key here: its card's id, or the gap's. */
const keyOf = (el: Element): string | undefined => (el as HTMLElement).dataset.card ?? ((el as HTMLElement).dataset.gap !== undefined ? 'gap' : undefined);

/**
 * A column's cards that slide to their new place when they move (a card lifted out, the gap opening
 * somewhere else, a task moved by someone). Only this column is measured, and only when it renders:
 * a layout animation library measures every animated element on the page each time, which on a big
 * board made every step of a drag slow. Before React changes the column it reads where each card is
 * shown, after it reads where each now sits, and slides each moved one from the first to the second.
 */
export class SlideStack extends Component<Props> {
  private el: HTMLDivElement | null = null;
  private readonly offsets = new Map<string, number>();
  private readonly running = new Map<string, AnimationPlaybackControls>();

  private readonly setEl = (el: HTMLDivElement | null): void => {
    this.el = el;
    const ref = this.props.stackRef;
    if (typeof ref === 'function') ref(el);
    else if (ref) (ref as { current: HTMLDivElement | null }).current = el;
  };

  private read(): Tops {
    const tops: Tops = new Map();
    for (const child of this.el?.children ?? []) {
      const key = keyOf(child);
      if (key) tops.set(key, (child as HTMLElement).offsetTop + (this.offsets.get(key) ?? 0));
    }
    return tops;
  }

  override getSnapshotBeforeUpdate(): Tops | null {
    return this.props.still || !this.el ? null : this.read();
  }

  override componentDidUpdate(_: Props, __: unknown, before: Tops | null): void {
    if (!before || !this.el) return;
    // Every read first, then every write: a read after a write lays the page out again, once per card.
    const moved: Array<{ key: string; el: HTMLElement; from: number }> = [];
    for (const child of this.el.children) {
      const key = keyOf(child);
      const was = key === undefined ? undefined : before.get(key);
      if (key === undefined || was === undefined) continue;
      const from = was - (child as HTMLElement).offsetTop;
      if (Math.abs(from) >= 0.5) moved.push({ key, el: child as HTMLElement, from });
    }
    for (const { key, el, from } of moved) this.slide(key, el, from);
  }

  override componentWillUnmount(): void {
    for (const run of this.running.values()) run.stop();
  }

  private slide(key: string, el: HTMLElement, from: number): void {
    this.running.get(key)?.stop();
    const place = (y: number): void => {
      this.offsets.set(key, y);
      el.style.transform = Math.abs(y) < 0.01 ? '' : `translateY(${y}px)`;
    };
    place(from);
    const run = animate(from, 0, {
      ...this.props.transition,
      onUpdate: place,
      onComplete: () => {
        place(0);
        this.offsets.delete(key);
        this.running.delete(key);
      },
    });
    this.running.set(key, run);
  }

  override render(): ReactNode {
    return (
      <div ref={this.setEl} className={this.props.className}>
        {this.props.children}
      </div>
    );
  }
}
