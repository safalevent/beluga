import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { CHUNK_TIMEOUT_MS, ChunkLoadError, type ChunkProblem, chunk, isChunkLoadError, onChunkProblem } from '../packages/mac/src/lib/chunks-model.js';

/** A chunk whose import never answers: what WebView2 does after long uptime (#370). */
const never = <T>(): Promise<T> => new Promise<T>(() => undefined);

describe('chunks (#370)', () => {
  let seen: ChunkProblem[];
  let stop: () => void;
  beforeEach(() => {
    vi.useFakeTimers();
    seen = [];
    stop = onChunkProblem((p) => seen.push(p));
  });
  afterEach(() => {
    stop();
    vi.useRealTimers();
  });

  it('gives up on an import that never answers, instead of waiting for good', async () => {
    const c = chunk('views/ProjectHome', never<string>);
    const loading = c.load();
    const outcome = loading.then(
      () => 'loaded',
      (err: unknown) => err,
    );
    await vi.advanceTimersByTimeAsync(CHUNK_TIMEOUT_MS - 1);
    // Still waiting, as React's lazy would be: nothing settled yet.
    let settled = false;
    void outcome.then(() => (settled = true));
    await Promise.resolve();
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    const err = await outcome;
    expect(err).toBeInstanceOf(ChunkLoadError);
    expect((err as ChunkLoadError).stalled).toBe(true);
    expect(isChunkLoadError(err)).toBe(true);
    expect(seen).toEqual([{ kind: 'stalled', chunk: 'views/ProjectHome', ms: CHUNK_TIMEOUT_MS, message: 'no answer after 20 s' }]);
  });

  it('notes a failed import and lets the next load try again', async () => {
    const importer = vi.fn().mockRejectedValueOnce(new TypeError('Failed to fetch dynamically imported module: http://tauri.localhost/assets/x.js')).mockResolvedValue('ok');
    const c = chunk('views/DiffView', importer);
    const err = await c.load().catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ChunkLoadError);
    expect((err as ChunkLoadError).stalled).toBe(false);
    expect(seen.map((p) => [p.kind, p.chunk])).toEqual([['failed', 'views/DiffView']]);
    await expect(c.load()).resolves.toBe('ok');
    expect(importer).toHaveBeenCalledTimes(2);
  });
});
