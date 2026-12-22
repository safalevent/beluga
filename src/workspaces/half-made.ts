/**
 * Git makes a worktree's own folder (`.git/worktrees/<name>`) file by file, and for a moment its
 * `commondir` is there but empty. Any other git command that looks at every worktree then dies with
 * "failed to read .git/worktrees/<name>/commondir" (BLG-1717): worktrees started together, or one an
 * agent makes by hand while Beluga lists them. The moment passes on its own, so the command is run
 * again. Not a queue: that would make big checkouts wait for each other, and it can't see a git
 * that Beluga didn't start.
 */
const HALF_MADE = /failed to read .*worktrees[\\/][^\\/]+[\\/]commondir/i;

/** Waits between tries, about 3 s in all; one still unreadable then is broken, and git's error is told. */
const WAITS_MS = [25, 50, 100, 200, 400, 800, 1600] as const;

export const isHalfMade = (err: unknown): boolean => err instanceof Error && HALF_MADE.test(err.message);

/** Commands that look at every worktree and can be run again from the start (not `branch -m`: it may have renamed already). */
const canRunAgain = (args: readonly string[]): boolean => args[0] === 'worktree' || args[0] === 'fetch' || (args[0] === 'branch' && args[1] === '-D');

type Run = (args: readonly string[]) => Promise<string>;

/**
 * What to run after a `worktree add -b <branch> <dir> <base>` that died: git makes the branch first,
 * so it may be there already, and the same command would say it exists. Then it's checked out as it is.
 */
async function nextTry(args: readonly string[], run: Run): Promise<readonly string[]> {
  const at = args.indexOf('-b');
  const branch = args[at + 1];
  if (args[0] !== 'worktree' || args[1] !== 'add' || at < 0 || !branch) return args;
  const made = await run(['rev-parse', '--verify', '--quiet', `refs/heads/${branch}`]).then(() => true, () => false);
  if (!made) return args;
  const rest = args.slice(2).filter((_, i) => i + 2 !== at && i + 2 !== at + 1);
  const flags = rest.filter((a) => a.startsWith('-') && a !== '--track');
  const dir = rest.find((a) => !a.startsWith('-'));
  return dir ? ['worktree', 'add', ...flags, dir, branch] : args;
}

/** Run git (`run`), again while another worktree is only half made. */
export async function pastHalfMade(args: readonly string[], run: Run): Promise<string> {
  let now = args;
  for (let i = 0; ; i++) {
    try {
      return await run(now);
    } catch (err) {
      const wait = WAITS_MS[i];
      if (wait === undefined || !canRunAgain(args) || !isHalfMade(err)) throw err;
      await new Promise((r) => setTimeout(r, wait));
      now = await nextTry(now, run);
    }
  }
}
