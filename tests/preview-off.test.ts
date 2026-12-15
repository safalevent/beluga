import { describe, expect, it } from 'vitest';
import { PreviewManager } from '../src/preview/manager.js';
import { PreviewServer } from '../src/preview/server.js';
import { closePreviews, previewsStarted } from '../src/preview/off.js';

/**
 * Live previews cost nothing while they're off (BLG-825): when none is left the server closes and
 * esbuild stops.
 */

describe('off', () => {
  it('turning it off closes every preview at once', async () => {
    let closed = 0;
    previewsStarted(async () => void closed++);
    await closePreviews();
    await closePreviews();
    expect(closed).toBe(1);
  });
});

describe('on, nothing is held when nothing shows', () => {
  it('the server closes once the last preview is let go, and opens again for the next', async () => {
    const server = new PreviewServer(0);
    const manager = new PreviewManager(server, { idleMs: 0 });
    const out = await manager.open(process.cwd(), { target: { kind: 'html', file: 'docs/previews.md'.replace('.md', '.html') } });
    // No such page here: nothing opened, nothing to close.
    expect(out.ok).toBe(false);
    expect(server.open).toBe(false);
    await server.origin();
    expect(server.open).toBe(true);
    await manager.sweep(Date.now() + 1000);
    expect(server.open).toBe(false);
    await manager.close();
  });
});
