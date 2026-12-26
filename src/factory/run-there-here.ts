import type { WorktreeCheck } from '../core/worktree-move.js';
import { type MoveCaller, sendOver } from '../machines/move-plan.js';
import { FACTORY_NOT_READY } from '../shared/factory.js';
import { MEMBER_REFUSED } from './member-coverage.js';
import { bringLater } from './artifact-pieces.js';
import type { RunThereAsk, RunThereResult } from './run-there.js';

/**
 * run_there, this Mac's side (BLG-1538): a copy of this worktree as it is now (its branch, changes not
 * committed, scratch folder; nothing committed or archived here, its agent may be at work) goes to
 * the factory, which runs the command in a short-lived worktree of yours and answers its output.
 */

export interface RunThereHereDeps {
  /** This daemon. */
  readonly local: MoveCaller;
  /** The factory, over your membership link (you, as a member). */
  readonly remote: MoveCaller;
  /** This computer, as the factory names where it came from. */
  readonly place: string;
  readonly factoryName: string;
}

/** The project as the ask names it; a chat with no worktree has none. */
export const projectSent = (check: Pick<WorktreeCheck, 'project' | 'chat'>): RunThereAsk['project'] => (check.chat ? { name: check.project.name, chat: true } : check.project);

/** Getting the project ready there (a first clone, its setup) comes before the command. */
const READY_GRACE_MS = 20 * 60_000;
const DEFAULT_RUN_SEC = 120;

/** How long to wait for a run's answer: its own time limit, and getting ready before it. */
export const runThereWaitMs = (timeoutSec = DEFAULT_RUN_SEC): number => timeoutSec * 1000 + READY_GRACE_MS;

const UNKNOWN_FIELD = /Bad arguments for \S+: Unrecognized key/;
/** What a Beluga from before a call or a field answers (a member's unknown call reads as refused, a chat's id as not a worktree's). */
const OLDER = [UNKNOWN_FIELD, /^Bad arguments for factory\.runThere: .*\^wt-/, /^Unknown method/, /isn’t a worktree this Beluga can read/];
const OLDER_FACTORY = [MEMBER_REFUSED, FACTORY_NOT_READY];

/** An older Beluga there, said with what to do about it; any other error as it is. */
export function olderThere(err: unknown, name: string, kind: 'computer' | 'factory'): Error {
  const text = err instanceof Error ? err.message : String(err);
  if (!OLDER.some((r) => r.test(text)) && !(kind === 'factory' && OLDER_FACTORY.includes(text))) return err instanceof Error ? err : new Error(text);
  const how = kind === 'factory' ? `an admin updates it from its page’s ••• › Update Beluga on ${name}…` : 'update Beluga there';
  return new Error(`${name} runs an older Beluga that can’t run this command for you: ${how}, then ask again. Nothing ran.`);
}

export async function sendAndRunThere(deps: RunThereHereDeps, factory: string, wsId: string, command: string, opts: { readonly keep?: boolean; readonly timeoutSec?: number; readonly artifacts?: readonly string[] } = {}): Promise<RunThereResult> {
  const check = (await deps.local.call('workspaces.moveCheck', wsId)) as WorktreeCheck;
  const packed = (await deps.local.call('workspaces.movePack', wsId, { to: deps.factoryName, snapshot: true, noPush: true })) as { token: string; chunks: number };
  await sendOver(deps.local, deps.remote, 'workspaces', packed, () => undefined, deps.factoryName);
  const ask = { sent: { token: packed.token, project: projectSent(check), from: deps.place }, ...(opts.keep ? { keep: true } : {}), ...(opts.timeoutSec ? { timeoutSec: opts.timeoutSec } : {}) };
  const run = async (more: { readonly artifacts?: readonly string[] }): Promise<RunThereResult> => (await deps.remote.call('factory.runThere', factory, wsId, command, { ...ask, ...more })) as RunThereResult;
  const { artifacts } = opts;
  if (!artifacts?.length) return run({});
  try {
    return await bringLater(deps.remote, await run({ artifacts }));
  } catch (err) {
    // A factory from before artifacts refused the field before it ran anything: the output still comes.
    if (check.chat || !(err instanceof Error && UNKNOWN_FIELD.test(err.message))) throw err;
    return { ...(await run({})), skipped: artifacts.map((p) => ({ path: p, why: `${deps.factoryName} runs an older Beluga that can’t send files back` })) };
  }
}

/** The output as the agent reads it. */
export function runThereWords(name: string, command: string, r: RunThereResult): string {
  if (!r.ok) return `${name} couldn’t run \`${command}\`: ${r.error ?? 'it failed'}`;
  const how = r.timedOut ? 'timed out' : r.exitCode ? `exit ${r.exitCode}` : 'exit 0';
  const kept =
    r.kept || r.copy?.state === 'kept'
      ? ` Its copy stays on ${name} until your user deletes it (keep).`
      : r.copy?.until !== undefined
        ? ` Its copy on ${name} stays ready for about ${Math.max(1, Math.round((r.copy.until - Date.now()) / 60_000))} min: after a change here, run it again and only the changes go.`
        : r.copy ? '' : ` Its copy on ${name} is gone.`;
  const setup = r.setup
    ? ` The project's setup there (\`${r.setup.command}\`) ${r.setup.why ? `did not run (${r.setup.why})` : `waits for a yes: your user can open ${name} in Beluga and answer the card in a chat there`}, so its dependencies can be missing or old. Tell your user.`
    : '';
  const secrets = r.secretsLeft ? ` ${r.secretsLeft} changed secret file${r.secretsLeft === 1 ? '' : 's'} stayed here.` : '';
  return `Ran \`${command}\` on ${name} (${how}${r.ms !== undefined ? `, ${Math.round(r.ms / 1000)} s` : ''}).${kept}${secrets}${setup}${r.truncated ? ' Only the end of its output came back.' : ''}\n\n${r.output ?? ''}`;
}
