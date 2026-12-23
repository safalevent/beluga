import path from 'node:path';
import type { Store } from '../core/store.js';
import { busyTerminals, psHere, runningHere } from '../machines/versions.js';
import { copiesAtWork } from '../machines/warm-copies-here.js';
import { ShortLived } from './run-there.js';

export interface AtWorkSession {
  readonly store: Pick<Store, 'getState'>;
  readonly workbench?: { readonly terminals?: { list(): ReadonlyArray<{ readonly running: boolean; readonly pid?: number }> } };
}

/**
 * What an update would stop on this factory, in words: agents at work (their background work keeps
 * their run open), programs in terminals, Claude Code sessions, and commands members run there
 * (run_on_place). None: the factory does nothing now.
 */
export async function factoryAtWork(session: AtWorkSession, dir: string, queued: number): Promise<string[]> {
  const state = session.store.getState();
  const shells = (session.workbench?.terminals?.list() ?? []).flatMap((t) => (t.running && t.pid !== undefined ? [t.pid] : []));
  const procs = shells.length ? await psHere() : [];
  const here = runningHere(state, procs ? busyTerminals(procs, shells) : shells.length);
  const sessions = state.claudeCode.sessions.filter((s) => s.status === 'working' && !s.own).length;
  const commands = new ShortLived(path.join(dir, 'run-there.json')).list().length + copiesAtWork(session);
  const some = (n: number, one: string, many: string): string[] => (n ? [`${n} ${n === 1 ? one : many}`] : []);
  return [
    ...here,
    // The queue's own count, for a run that has no card yet.
    ...(queued && !here.some((w) => w.includes('agent')) ? some(queued, 'run starting', 'runs starting') : []),
    ...some(sessions, 'Claude Code session working', 'Claude Code sessions working'),
    ...some(commands, 'command from a member’s computer', 'commands from members’ computers'),
  ];
}
