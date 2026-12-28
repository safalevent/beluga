import { describe, expect, it } from 'vitest';
import { sendSorting } from '../src/factory/sorting.js';
import { NO_SORTING } from '../src/shared/sorting.js';

describe('telling a factory how you sort your chats', () => {
  it('once per link, and again when you change it, also to one that refuses it', () => {
    let state = { prefs: NO_SORTING, factories: [{ id: 'box', online: false }] };
    let heard = (): void => undefined;
    const told: boolean[] = [];
    const stop = sendSorting({ subscribe: (l) => ((heard = l), () => undefined), state: () => state, tell: (_id, s) => (told.push(s.chatCategories), Promise.reject(new Error('an older factory'))) });
    const now = (next: Partial<typeof state>): void => ((state = { ...state, ...next }), heard());
    now({ factories: [{ id: 'box', online: true }] });
    now({});
    expect(told).toEqual([false]);
    now({ prefs: { ...NO_SORTING, chatCategories: true } });
    now({ factories: [{ id: 'box', online: false }] });
    now({ factories: [{ id: 'box', online: true }] });
    expect(told).toEqual([false, true, true]);
    stop();
  });
});
