import type { UpdateOutcome } from '../workspaces/sync.js';

const plural = (n: number, word: string): string => `${n} ${word}${n === 1 ? '' : 's'}`;
const some = (files: readonly string[]): string => files.slice(0, 3).join(', ') + (files.length > 3 ? '…' : '');

/**
 * How Update main went, in a line (the branch's Update main step, on the Mac and the phone). `ok`: main has
 * what its remote has now. `said`: the daemon already toasted it (MainSync's own report), so the Mac needn't.
 */
export function updateWords(out: UpdateOutcome): { readonly text: string; readonly ok: boolean; readonly said: boolean } {
  switch (out.kind) {
    case 'updated':
      return { text: `${out.branch} is up to date${out.commits ? ` (${plural(out.commits, 'new commit')})` : ''}${out.carried?.length ? ' · your changes are back' : ''}`, ok: true, said: true };
    case 'up_to_date':
      return { text: `${out.branch} is already up to date with ${out.upstream}`, ok: true, said: true };
    case 'no_upstream':
      return { text: `${out.branch} doesn’t track a remote branch, so there’s nothing to update from`, ok: false, said: true };
    case 'fetch_failed':
      return { text: out.message, ok: false, said: true };
    case 'dirty':
      if (out.clash)
        return { text: `Didn’t update ${out.branch}: ${out.upstream} changed the same lines you’re editing in the main folder (${some(out.files)}). Commit them, or use Stash and Update on the project’s main bar to resolve it`, ok: false, said: false };
      return { text: `Didn’t update ${out.branch}: ${out.upstream} changed files you’re editing in the main folder (${some(out.files)}). Commit or stash them, then update`, ok: false, said: false };
    case 'diverged':
      return { text: `Didn’t update ${out.branch}: it has ${plural(out.ahead, 'commit')} ${out.upstream} doesn’t, and ${out.upstream} has ${plural(out.behind, 'new commit')}. The project’s main bar can bring them together`, ok: false, said: false };
    case 'busy':
      return { text: `A ${out.operation} is stopped halfway in the main folder: finish it, then update`, ok: false, said: false };
    case 'failed':
      return { text: `Couldn’t update: ${out.message}`, ok: false, said: false };
  }
}
