import { readFileSync } from 'node:fs';
import { readNewest } from '../core/place-file.js';
import { writeJson } from './store.js';

/**
 * Turns in the main folder (BLG-1068): per project (by its main folder), which task holds the main
 * folder (none: you do) and which wait, in order. Kept in turns.json so a restart knows who has it.
 * The git of handing it over is turns-git.ts; this is only who and in what order.
 */

export interface TurnLine {
  /** The task working in the main folder now; unset: you have it. */
  readonly holder?: string;
  /** Tasks waiting for it, first in line first. */
  readonly waiting: readonly string[];
}

const EMPTY: TurnLine = { waiting: [] };

export class Turns {
  private lines: Record<string, TurnLine>;

  constructor(private readonly file: string) {
    try {
      const raw = JSON.parse(readNewest(file)) as Record<string, TurnLine>;
      this.lines = Object.fromEntries(Object.entries(raw).filter(([, l]) => l && Array.isArray(l.waiting)));
    } catch {
      this.lines = {};
    }
  }

  /** The line for the project at `root`. */
  of(root: string): TurnLine {
    return this.lines[root] ?? EMPTY;
  }

  /** Where task `id` stands: holding the main folder, waiting (1 is next), or not in a line. */
  placeOf(root: string, id: string): 'holding' | number | undefined {
    const line = this.of(root);
    if (line.holder === id) return 'holding';
    const at = line.waiting.indexOf(id);
    return at < 0 ? undefined : at + 1;
  }

  private set(root: string, line: TurnLine): void {
    const empty = !line.holder && !line.waiting.length;
    const { [root]: _gone, ...rest } = this.lines;
    this.lines = empty ? rest : { ...rest, [root]: line };
    try {
      writeJson(this.file, this.lines);
    } catch {
      // Kept in memory: the next change writes it again.
    }
  }

  /** A new task joins the end of the line. */
  join(root: string, id: string): void {
    const line = this.of(root);
    if (line.holder === id || line.waiting.includes(id)) return;
    this.set(root, { ...line, waiting: [...line.waiting, id] });
  }

  /**
   * Task `to` (or you, undefined) holds the main folder now. The one who held it goes to the front
   * of the line (`requeue`: it gave the turn away and still has work) or out of it.
   */
  give(root: string, to: string | undefined, requeue: boolean): void {
    const line = this.of(root);
    const from = line.holder;
    const waiting = line.waiting.filter((w) => w !== to && w !== from);
    this.set(root, { ...(to ? { holder: to } : {}), waiting: requeue && from ? [from, ...waiting] : waiting });
  }

  /** Task `id` leaves the line (deleted, archived). The one holding the main folder gives it first (give()). */
  leave(root: string, id: string): void {
    const line = this.of(root);
    this.set(root, { ...line, waiting: line.waiting.filter((w) => w !== id) });
  }
}
