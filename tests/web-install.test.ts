import { describe, expect, it } from 'vitest';
import { isPublicFile } from '../src/daemon/web-access.js';

describe('the installable web app', () => {
  it('only the manifest and icons are public', () => {
    expect(isPublicFile('/manifest.webmanifest')).toBe(true);
    expect(isPublicFile('/icons/icon-192.png')).toBe(true);
    expect(isPublicFile('/icons/../daemon.json')).toBe(false);
    expect(isPublicFile('/icons/x.js')).toBe(false);
    expect(isPublicFile('/index.html')).toBe(false);
    expect(isPublicFile('/')).toBe(false);
  });
});
