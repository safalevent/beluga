import { type KeyboardEvent, type PointerEvent, useEffect, useRef, useState } from 'react';
import type { BranchStepId } from '@beluga/core/branch-state.js';

/** How long the main button is held before a one-way step runs. */
export const HOLD_MS = 650;

/** How long a too-short press shows that the button needs holding. */
const NUDGE_MS = 1600;

/**
 * Steps that can't be taken back and run with no sheet of their own: merging on GitHub, merging
 * past its checks, landing on main, and pushing main. As the main button they run only when held,
 * so a quick or impulsive click does nothing. Steps with a sheet or a dialog (Merge into main,
 * Delete, Archive) already ask first.
 */
const HOLD_STEPS: ReadonlySet<BranchStepId> = new Set<BranchStepId>(['merge_pr', 'merge_admin', 'land', 'push_main']);

export const holdsToRun = (id: BranchStepId | undefined): boolean => id !== undefined && HOLD_STEPS.has(id);

export interface Hold {
  /** Filling: the press has not been long enough yet. */
  readonly holding: boolean;
  /** A press let go too soon: the button shows that it needs holding. */
  readonly nudged: boolean;
  readonly bind: {
    readonly onPointerDown: (e: PointerEvent<HTMLButtonElement>) => void;
    readonly onPointerUp: () => void;
    readonly onPointerLeave: () => void;
    readonly onPointerCancel: () => void;
    readonly onKeyDown: (e: KeyboardEvent<HTMLButtonElement>) => void;
    readonly onKeyUp: (e: KeyboardEvent<HTMLButtonElement>) => void;
  };
}

/**
 * Press and hold to run (pointer, Return or Space). Letting go early runs nothing and nudges.
 * `target`: what it acts on; when that changes mid-press, the press ends and runs nothing.
 * `enabled` false: the binds do nothing, and the button's own click runs as usual.
 */
export function useHoldToConfirm(enabled: boolean, onDone: () => void, target = ''): Hold {
  const [holding, setHolding] = useState(false);
  const [nudged, setNudged] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const nudgeTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      clearTimeout(nudgeTimer.current);
    },
    [],
  );
  // The step changed (or isn't one-way anymore): no hold carries over.
  useEffect(() => {
    if (enabled) return;
    clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
    setNudged(false);
  }, [enabled]);

  useEffect(
    () => () => {
      clearTimeout(timer.current);
      timer.current = undefined;
      setHolding(false);
    },
    [target],
  );

  const start = (): void => {
    if (!enabled || timer.current) return;
    clearTimeout(nudgeTimer.current);
    setNudged(false);
    setHolding(true);
    timer.current = setTimeout(() => {
      timer.current = undefined;
      setHolding(false);
      done.current();
    }, HOLD_MS);
  };
  const stop = (): void => {
    if (!timer.current) return;
    clearTimeout(timer.current);
    timer.current = undefined;
    setHolding(false);
    setNudged(true);
    nudgeTimer.current = setTimeout(() => setNudged(false), NUDGE_MS);
  };
  const isPress = (e: KeyboardEvent<HTMLButtonElement>): boolean => e.key === 'Enter' || e.key === ' ';

  return {
    holding,
    nudged,
    bind: {
      onPointerDown: (e) => {
        if (e.button === 0) start();
      },
      onPointerUp: stop,
      onPointerLeave: stop,
      onPointerCancel: stop,
      onKeyDown: (e) => {
        if (!enabled || !isPress(e)) return;
        e.preventDefault();
        if (!e.repeat) start();
      },
      onKeyUp: (e) => {
        if (!enabled || !isPress(e)) return;
        e.preventDefault();
        stop();
      },
    },
  };
}
