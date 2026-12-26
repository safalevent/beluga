import { AsyncLocalStorage } from 'node:async_hooks';
import type { SentinelMark } from '../../shared/sentinel-mark.js';

/**
 * Which sentinel the code runs for right now, when nobody asked for it: a tool its turn called, or
 * its run making a place to work. Every chat and worktree made meanwhile keeps the mark on its
 * record (WorkspaceController), by whatever tool it is made. As acting-agent.ts does for an external
 * agent: around each call, never around a whole run, whose runtime may be shared.
 */
const acting = new AsyncLocalStorage<SentinelMark>();

export const asSentinel = <T>(mark: SentinelMark, work: () => T): T => acting.run(mark, work);

export const actingSentinel = (): SentinelMark | undefined => acting.getStore();

/** The same tools, each call made as that sentinel's. */
export function markedTools<T extends object>(tools: T, mark: SentinelMark): T {
  return Object.fromEntries(
    Object.entries(tools).map(([name, tool]) => [name, typeof tool === 'function' ? (...args: unknown[]): unknown => asSentinel(mark, () => (tool as (...a: unknown[]) => unknown)(...args)) : tool]),
  ) as T;
}
