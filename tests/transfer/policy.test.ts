import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { GB, MB, QUIET_BYTES, askedForFile, confirmPhrase, decideTransfer, formatEta, offersAlways, progressLine, transferTier, transmitLabel, typedConfirmOk } from '../../src/shared/transfer-policy.js';
import { checkDisk, diskNeeded, freeBytes } from '../../src/core/transfer/disk.js';

describe('big file tiers (BLG-1294)', () => {
  const quiet = QUIET_BYTES.get_file;

  it('sorts a size into quiet, ask, strong and huge', () => {
    expect(transferTier(10 * MB, quiet)).toBe('quiet');
    expect(transferTier(71 * MB, quiet)).toBe('ask');
    expect(transferTier(2 * GB, quiet)).toBe('ask');
    expect(transferTier(2 * GB + 1, quiet)).toBe('strong');
    expect(transferTier(5 * GB + 1, quiet)).toBe('huge');
  });

  it('asks over the old limit, and not under it', () => {
    expect(decideTransfer({ size: 10 * MB, quiet })).toBe('go');
    expect(decideTransfer({ size: 71 * MB, quiet })).toBe('ask');
    // Someone you don't trust: asked at any size.
    expect(decideTransfer({ size: 1 * MB, quiet, alwaysAsk: true })).toBe('ask');
  });

  it('an explicit ask in your message skips the prompt only below 2 GB', () => {
    expect(decideTransfer({ size: 71 * MB, quiet, explicitAsk: true })).toBe('go');
    expect(decideTransfer({ size: 2 * GB, quiet, explicitAsk: true })).toBe('go');
    expect(decideTransfer({ size: 2 * GB + 1, quiet, explicitAsk: true })).toBe('ask');
    expect(decideTransfer({ size: 6 * GB, quiet, explicitAsk: true })).toBe('ask');
  });

  it('"Always from this person" covers up to 2 GB, never the big tiers', () => {
    expect(decideTransfer({ size: 500 * MB, quiet, alwaysFrom: true })).toBe('go');
    expect(decideTransfer({ size: 3 * GB, quiet, alwaysFrom: true })).toBe('ask');
    expect(offersAlways('ask')).toBe(true);
    expect(offersAlways('strong')).toBe(false);
    expect(offersAlways('huge')).toBe(false);
  });

  it('names the action and the size on the confirm button', () => {
    expect(transmitLabel(71 * MB)).toBe('Transmit 71 MB file');
    expect(transmitLabel(140 * MB, 3)).toBe('Transmit 140 MB in 3 files');
    expect(transmitLabel(2.4 * GB)).toBe('Transmit 2.4 GB file');
  });

  it('a typed confirm matches the size as shown, ignoring spaces and case', () => {
    const size = 2.4 * GB;
    expect(confirmPhrase(size)).toBe('2.4 GB');
    expect(typedConfirmOk('2.4 GB', size)).toBe(true);
    expect(typedConfirmOk('2.4gb', size)).toBe(true);
    expect(typedConfirmOk('2.4', size)).toBe(false);
    expect(typedConfirmOk('', size)).toBe(false);
  });

  it('reads an explicit ask from your own words', () => {
    expect(askedForFile('get me the build zip', 'BotCooksalot-mac.zip')).toBe(true);
    expect(askedForFile('can you grab BotCooksalot-mac for me', 'BotCooksalot-mac.zip')).toBe(true);
    expect(askedForFile('download report.pdf', 'report.pdf')).toBe(true);
    // Names it, but doesn't ask to fetch it.
    expect(askedForFile('what is in the build zip?', 'BotCooksalot-mac.zip')).toBe(false);
    // Asks to fetch something else.
    expect(askedForFile('get me the logs', 'BotCooksalot-mac.zip')).toBe(false);
    expect(askedForFile(undefined, 'a.zip')).toBe(false);
  });

  it('says progress with speed and time left', () => {
    expect(progressLine(71 * MB, 120 * MB, 4 * MB)).toBe('71 MB of 120 MB · 4 MB/s · about 12 s left');
    expect(progressLine(0, 120 * MB, 0)).toBe('0 KB of 120 MB');
    expect(formatEta(90)).toBe('about 2 min');
    expect(formatEta(3 * 3600 + 600)).toBe('about 3 h 10 min');
  });
});

describe('the disk check (BLG-1294)', () => {
  it('blocks a file that would not fit, saying how much it needs and how much is free', async () => {
    const check = await checkDisk('/anywhere', 71 * MB, 0, async () => 40 * MB);
    expect(check.ok).toBe(false);
    expect(check.needed).toBe(diskNeeded(71 * MB));
    expect(check.message).toBe(`needs ${Math.round(diskNeeded(71 * MB) / MB)} MB, 40 MB free`);
  });

  it('lets one through with room to spare, and counts a partial file already there', async () => {
    const fits = await checkDisk('/anywhere', 71 * MB, 0, async () => 10 * GB);
    expect(fits).toMatchObject({ ok: true });
    expect(fits.freeAfter).toBe(10 * GB - 71 * MB);
    // 60 MB of it already came: only the rest needs room.
    const resumed = await checkDisk('/anywhere', 71 * MB, 60 * MB, async () => 80 * MB);
    expect(resumed.ok).toBe(true);
  });

  it('reads the real free space of a folder that does not exist yet', async () => {
    const dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'blg-disk-')), 'not', 'yet');
    expect(await freeBytes(dir)).toBeGreaterThan(0);
  });
});
