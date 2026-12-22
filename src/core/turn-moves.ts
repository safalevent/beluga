/** A worktree that work_in_project made for the chat in this turn. */
interface TurnMove {
  readonly task: string;
  /** The project it is of, by name (undefined: Beluga could not name it). */
  readonly project: string | undefined;
  /** In a new scratch project, made for it. */
  readonly fresh: boolean;
  readonly worktree: string;
}

/** Letters and digits only: the same task said with other spaces, case or punctuation is the same task. */
const wordsOf = (task: string): string => task.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();

/**
 * The worktrees one turn got with work_in_project. The first one ends the turn: the work goes on
 * there in the next turn, which Beluga starts. Calls made side by side run one after another, so
 * two different changes get two worktrees, and the turn ends after the last of them.
 */
export class TurnMoves {
  private made: readonly TurnMove[] = [];
  private pending = 0;
  private last: Promise<unknown> = Promise.resolve();
  /** The agent went on with a tool after the move, so what it says of this turn may be wrong. */
  private wentOn = false;

  /** Run one work_in_project call once those before it are done. */
  async next(call: () => Promise<string>): Promise<string> {
    this.pending++;
    const mine = this.last.then(call);
    this.last = mine.catch(() => undefined);
    try {
      return await mine;
    } finally {
      this.pending--;
    }
  }

  add(move: TurnMove): void {
    this.made = [...this.made, move];
  }

  /** A tool call started: after the move, the agent did not stop. */
  noteTool(): void {
    if (this.over) this.wentOn = true;
  }

  /**
   * The worktree this turn already has for the same work: the same task (in the same project, when
   * the call names one), or any task in that project from an agent that went on after the move.
   */
  repeats(task: string, where: { readonly project?: string | undefined; readonly fresh: boolean }): TurnMove | undefined {
    return this.made.find((m) => {
      const here = where.fresh ? m.fresh : where.project === undefined || where.project === m.project;
      return here && (this.wentOn || wordsOf(m.task) === wordsOf(task));
    });
  }

  /** Set once the turn is over: the short line it ends with. */
  get over(): string | undefined {
    if (this.pending || !this.made.length) return undefined;
    const names = this.made.map((m) => `“${m.worktree}”`).join(' and ');
    return `The work goes on in the ${this.made.length > 1 ? 'worktrees' : 'worktree'} ${names}.`;
  }

  /** The turn's answer: the agent's own when it stopped as told, else Beluga's line. */
  answer(final: string | undefined): string | undefined {
    const line = this.over;
    return line && (this.wentOn || !final?.trim()) ? line : final;
  }

  /** Whether the agent's words still count: not once it went on after the move. */
  get muted(): boolean {
    return this.wentOn;
  }
}
