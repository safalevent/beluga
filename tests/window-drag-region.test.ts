import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const SRC = path.join('packages', 'mac', 'src');

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) return files(p);
    return /\.(css|tsx?)$/.test(e.name) ? [p] : [];
  });
}

describe('the window title areas (B2-54)', () => {
  // WebView2 turns an app-region: drag area into the window's title bar, which takes every click
  // in it; on some Windows PCs the no-drag holes failed and the title-bar buttons went dead.
  // Dragging is Tauri's script reading data-tauri-drag-region, on every platform.
  it('never marks an area as the title bar through CSS app-region', () => {
    const offenders = files(SRC).filter((f) => /app-region|AppRegion/.test(readFileSync(f, 'utf8')));
    expect(offenders).toEqual([]);
  });
});
