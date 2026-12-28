import type { ChildProcess } from 'node:child_process';
import os from 'node:os';
import type { SpawnOptions, SpawnedProcess } from '@anthropic-ai/claude-agent-sdk';
import { endTree, spawn } from '../../../core/proc.js';
import type { RunProcess } from '../../types.js';

/** How long Claude Code gets to exit on SIGTERM before it's killed outright. */
const KILL_GRACE_MS = 3_000;

/** Whether a child process still runs. */
const running = (child: ChildProcess): boolean => child.exitCode === null && child.signalCode === null;

/** Resolves once `child` exits, or after `ms` (false: still running). */
function exited(child: ChildProcess, ms: number): Promise<boolean> {
  if (!running(child)) return Promise.resolve(true);
  return new Promise((resolve) => {
    const timer = setTimeout(() => {
      child.off('exit', onExit);
      resolve(!running(child));
    }, ms);
    const onExit = (): void => {
      clearTimeout(timer);
      resolve(true);
    };
    child.once('exit', onExit);
  });
}

/** End a process for sure: SIGTERM, then SIGKILL after `graceMs`. Resolves once it's gone. */
export async function endProcess(child: ChildProcess, graceMs = KILL_GRACE_MS, platform: NodeJS.Platform = process.platform): Promise<void> {
  if (!running(child)) return;
  // Windows has no SIGTERM to pass on: end the tree, so the turn's shells go too (B22-83). The kill after it waits for it.
  if (platform === 'win32') endTree(child);
  child.kill('SIGTERM');
  if (await exited(child, graceMs)) return;
  child.kill('SIGKILL');
  await exited(child, graceMs);
}

/** A run's handle on its Claude Code process. */
function runProcess(child: ChildProcess & { pid: number }, graceMs = KILL_GRACE_MS): RunProcess {
  const exited = running(child) ? new Promise<void>((resolve) => child.once('exit', () => resolve())) : Promise.resolve();
  return { pid: child.pid, alive: () => running(child), kill: () => endProcess(child, graceMs), exited };
}

/** Add `data`'s non-empty lines to `lines`, keeping only the last `keep`. */
export function keepLines(lines: string[], data: string, keep: number): void {
  lines.push(...data.split('\n').filter((l) => l.trim()));
  if (lines.length > keep) lines.splice(0, lines.length - keep);
}

/** How much a worktree's Claude Code yields the CPU (0–19; its tests and typechecks inherit it). */
export const WORKTREE_NICE = 10;

/** Lower a worktree run's priority (it carries KLAUD_WORKTREE): what it starts, test runs most of all, yields to you. */
export function niceForWorktree(pid: number, env: Readonly<Record<string, string | undefined>> | undefined): boolean {
  if (!env?.KLAUD_WORKTREE) return false;
  try {
    os.setPriority(pid, WORKTREE_NICE);
    return true;
  } catch {
    return false;
  }
}

/**
 * Spawns Claude Code as the SDK itself would, but hands us the process, so a run that won't end
 * can be told dead and killed (see AgentRunInput.onProcess). Its stderr is read (an unread pipe
 * would stall it) and handed to `onStderr`: the SDK reads none from a process we spawn, so this is
 * the only way a crash keeps its last words (see shared/run-failure.ts). A worktree's run is niced
 * (see niceForWorktree) before it starts anything.
 */
export function trackedSpawn(onSpawn: (proc: RunProcess) => void, onStderr?: (chunk: string) => void, platform: NodeJS.Platform = process.platform): { spawn: (options: SpawnOptions) => SpawnedProcess } {
  return {
    spawn: ({ command, args, cwd, env, signal }) => {
      // Windows ends only the process itself on abort: the shells a turn started (a `sleep`, a dev server) went on
      // holding the task's folder, so Archive and Delete refused (B22-83). There a stop ends the whole tree, and what the
      // SDK does next (it closes Claude Code's input, then kills it) waits for that: endTree in core/proc.ts.
      const tree = platform === 'win32';
      const child = spawn(command, args, { cwd, env, ...(tree ? {} : { signal }), stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true });
      if (tree && signal) {
        if (signal.aborted) endTree(child);
        else signal.addEventListener('abort', () => endTree(child), { once: true });
      }
      child.stderr.setEncoding('utf8');
      child.stderr.on('data', (chunk: string) => onStderr?.(chunk));
      // Its pid comes with 'spawn' on Windows, where another thread starts it.
      const started = (): void => {
        niceForWorktree(child.pid!, env);
        onSpawn(runProcess(child as ChildProcess & { pid: number }));
      };
      if (child.pid !== undefined) started();
      else child.once('spawn', started);
      return child;
    },
  };
}

/** For a short call to Claude Code with no run behind it: on Windows the SDK would start it on the engine's own thread. */
export const shortCallSpawn = (): { spawnClaudeCodeProcess?: (options: SpawnOptions) => SpawnedProcess } => (process.platform === 'win32' ? { spawnClaudeCodeProcess: trackedSpawn(() => undefined).spawn } : {});
