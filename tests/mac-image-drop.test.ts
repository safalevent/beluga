import { describe, expect, it } from 'vitest';
import { dropHits } from '../packages/mac/src/chat/drop-model.js';
import { boxTakesFiles } from '../packages/mac/src/lib/file-drop.js';

/** Files dragged from Finder onto a conversation (BLG-2). */
describe('Finder drops', () => {
  const box = { left: 100, top: 50, right: 500, bottom: 450 };
  it('hits the conversation in physical pixels, never a hidden one', () => {
    expect(dropHits(box, 200, 100)).toBe(true);
    expect(dropHits(box, 400, 200, 2)).toBe(true);
    expect(dropHits(box, 1200, 200, 2)).toBe(false);
    expect(dropHits(box, 50, 100)).toBe(false);
    expect(dropHits({ left: 0, top: 0, right: 0, bottom: 0 }, 0, 0)).toBe(false);
    expect(dropHits(undefined, 10, 10)).toBe(false);
  });
});

/** On Windows the page takes the drag itself (so a panel tab can be dragged too) and reports it as the app would. */
describe('files dropped on the page (Windows)', () => {
  it('attaches a dropped file once: by its path when the app hands it over, else by the box', () => {
    // Windows, in the app, a box that hears the app's drops: the app's path is the one.
    expect(boxTakesFiles({ platform: 'windows', inApp: true, hearsAppDrops: true })).toBe(false);
    // A box that doesn't hear them (the plan ask) takes the drop itself.
    expect(boxTakesFiles({ platform: 'windows', inApp: true, hearsAppDrops: false })).toBe(true);
    // The web version has no paths: the box takes it.
    expect(boxTakesFiles({ platform: 'windows', inApp: false, hearsAppDrops: true })).toBe(true);
    // A Mac and Linux: the page only sees its own drags (Finder's go to the app), as before.
    expect(boxTakesFiles({ platform: 'mac', inApp: true, hearsAppDrops: true })).toBe(true);
    expect(boxTakesFiles({ platform: 'linux', inApp: true, hearsAppDrops: true })).toBe(true);
  });
});
