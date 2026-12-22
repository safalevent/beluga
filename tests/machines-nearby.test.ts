import { describe, expect, it } from 'vitest';
import { announcementRecords, announcementsIn } from '../src/machines/nearby.js';

/** What a new device says on the local network, and what an app takes from it (BLG-1398). */

const link = 'beluga://computer#abcdefghijklmnopqrstuv';

describe('nearby announcements', () => {
  it('an app reads back what a new device says', () => {
    const said = { id: '0123456789ab', name: 'Studio', platform: 'windows' as const, link };
    expect(announcementsIn(announcementRecords(said))).toEqual([said]);
  });

  it('ignores anything that is not a pairing of ours', () => {
    const [ptr, txt] = announcementRecords({ id: '0123456789ab', name: 'Studio', platform: 'macos', link });
    const withData = (data: string[]) => [{ ...txt!, data } as typeof txt & {}];
    expect(announcementsIn([ptr!])).toEqual([]);
    expect(announcementsIn(withData(['v=1', 'n=Studio', 'p=macos', 'l=beluga://device#abcdefghijklmnopqrstuv']))).toEqual([]);
    expect(announcementsIn(withData(['v=1', 'n=Studio', 'p=amiga', `l=${link}`]))).toEqual([]);
    expect(announcementsIn(withData(['v=2', 'n=Studio', 'p=macos', `l=${link}`]))).toEqual([]);
    expect(announcementsIn([{ ...txt!, name: `nope._beluga-pair._tcp.local` } as typeof txt & {}])).toEqual([]);
    // A name is cleaned of control characters.
    expect(announcementsIn(withData(['v=1', 'n=Stu‮dio\n', 'p=macos', `l=${link}`]))[0]?.name).toBe('Studio');
  });
});
