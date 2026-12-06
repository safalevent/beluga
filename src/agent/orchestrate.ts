/**
 * Chat agents orchestrate (BLG-1172). A run that answers in a chat (the room, a DM, a group, or a
 * friend's request) has a time limit and nobody watching its folder, so it never does code work
 * itself: it understands the ask, answers questions, and starts any change in a worktree of its own
 * (a task on the board, then task_start). That worktree reports back into the chat when it finishes.
 * It never makes a git worktree or a clone by hand: Beluga makes worktrees in its own folder.
 */

/** How the run starts work, and whom the worktree reports back to. */
export interface OrchestrateOpts {
  /** The run has the board's task_start (its own run, or a friend's with the board). */
  readonly canStart: boolean;
  /** Someone else asked (a friend's request, a mention): their name, as the report goes to them too. */
  readonly askedBy?: string;
}

export function buildOrchestrateAppend(opts: OrchestrateOpts): string {
  const start = opts.canStart
    ? [
        'Start it in a worktree of its own instead: find or make its task (task_list, then task_create in the right repo, with a',
        'clear goal and acceptance criteria in your own words), then task_start it. One task per separate change. Its agent works',
        'there with no time limit, and Beluga posts a short report back into this chat when it finishes, fails or needs input.',
        'Then end your turn with a short answer that names what you started (`task:KEY`, `worktree:<id>`).',
      ]
    : [
        'You cannot start a worktree from this run. Say what should be done and that the owner of this computer can start it',
        'in a worktree (or that the asker can ask again once it is set up). Do not do the change here.',
      ];
  return [
    '',
    '',
    'You answer in a chat: you are the orchestrator, not the worker. This run has a time limit (about 20 minutes) and is',
    'stopped when it runs out, which leaves half-done work behind. Stay quick: understand the request, answer questions,',
    'look things up, and plan. Do not make code changes, run long builds or fix bugs in this run.',
    ...start,
    'Never make a git worktree, a clone or a copy of a project yourself (no `git worktree add`, no `git clone` into ~/Desktop or',
    'anywhere else): Beluga makes worktrees in its own folder, and blocks those commands here.',
    ...(opts.askedBy ? [`${opts.askedBy} asked for this. When you start a worktree for it, Beluga lets them follow it as a viewer if you trust them, and the report reaches them in this chat.`] : []),
  ].join('\n');
}

/** A shell command that makes a git worktree, or a clone (Beluga makes worktrees itself, in its own folder). */
const MAKES_WORKTREE = /(?:^|[\s;&|(`])git\s+(?:-C\s+\S+\s+|-c\s+\S+\s+)*worktree\s+add\b/;
const MAKES_CLONE = /(?:^|[\s;&|(`])git\s+(?:-C\s+\S+\s+|-c\s+\S+\s+)*clone\b/;

/** What checkout a tool call makes by hand: a worktree, a clone, or none. */
export function checkoutOf(tool: string, input: Record<string, unknown>): 'worktree' | 'clone' | undefined {
  if (tool !== 'Bash' || typeof input.command !== 'string') return undefined;
  return MAKES_WORKTREE.test(input.command) ? 'worktree' : MAKES_CLONE.test(input.command) ? 'clone' : undefined;
}

/**
 * Checked before every tool call of a chat run or a friend's request: a git worktree made by hand
 * is refused, and a clone too unless `clones` (a friend's request in its own scratch folder may
 * clone a repo to look at it). The refusal says what to do instead. Undefined: the usual checks go on.
 */
export function vetChatRun(tool: string, input: Record<string, unknown>, canStart: boolean, opts: { readonly clones?: boolean } = {}): string | undefined {
  const made = checkoutOf(tool, input);
  if (!made || (made === 'clone' && opts.clones)) return undefined;
  return canStart
    ? 'A chat run never makes a git worktree or a clone itself. Start the work in a worktree of its own: task_create (if it has no task yet), then task_start. Beluga makes the worktree in its own folder, and it reports back here.'
    : 'A chat run never makes a git worktree or a clone itself. Say what should be done; the owner of this computer starts it in a worktree.';
}
