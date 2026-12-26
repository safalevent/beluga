/**
 * Work a sentinel set going, with nobody asking for it (docs/sentinel-bots.md): kept on a worktree's
 * or a chat's own record from the moment it is made, so what it does later still counts as the
 * sentinel's however long ago that run was. Browser-safe.
 */
export interface SentinelMark {
  /** The sentinel (none: a Sentinel chat that is no sentinel's own). */
  readonly id?: string;
  /** The run of it, when a run did. */
  readonly runId?: string;
  /** It didn't have it made, it only wrote there: what it does next is the sentinel's, the chat stays yours. */
  readonly wroteIn?: true;
}
