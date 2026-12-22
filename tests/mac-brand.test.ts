import { describe, expect, it } from 'vitest';
import { brandText } from '../packages/mac/src/lib/brand.js';

/** Core messages in the Mac app's words: "Beluga" in prose, names and commands untouched (packages/mac/src/lib/brand.ts). */
describe('brandText', () => {
  it('says Beluga for the old name too (a peer on a version from before the rename)', () => {
    expect(brandText('The host has a newer klaud.')).toBe('The host has a newer Beluga.');
    expect(brandText("klaud's network, until klaud quits.")).toBe("Beluga's network, until Beluga quits.");
  });

  it('leaves commands, links, paths, files, branches and identifiers alone', () => {
    expect(brandText('The host has a newer beluga. Run beluga update, then join again')).toBe('The host has a newer Beluga. Run beluga update, then join again');
    expect(brandText('They run beluga join <link>.')).toBe('They run beluga join <link>.');
    expect(brandText('They run klaud join <link>.')).toBe('They run klaud join <link>.');
    expect(brandText('Try beluga --help')).toBe('Try beluga --help');
    expect(brandText('Open beluga://join/abc to join')).toBe('Open beluga://join/abc to join');
    expect(brandText('Open klaud://join/abc to join')).toBe('Open klaud://join/abc to join');
    expect(brandText('Logs are in ~/.beluga/logs and ~/Downloads/beluga')).toBe('Logs are in ~/.beluga/logs and ~/Downloads/beluga');
    expect(brandText('Saved to app/beluga.json. Commit it to share it')).toBe('Saved to app/beluga.json. Commit it to share it');
    expect(brandText('Saved to app/klaud.json. Commit it to share it')).toBe('Saved to app/klaud.json. Commit it to share it');
    expect(brandText('On branch beluga/add-auth')).toBe('On branch beluga/add-auth');
    expect(brandText('Shared as beluga-attachments')).toBe('Shared as beluga-attachments');
  });

  it('never touches code', () => {
    expect(brandText('Paste `beluga join` into beluga')).toBe('Paste `beluga join` into Beluga');
    expect(brandText('beluga says:\n```\nbeluga is great\n```')).toBe('Beluga says:\n```\nbeluga is great\n```');
  });
});
