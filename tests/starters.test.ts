import { describe, expect, it } from 'vitest';
import { splitStarters, withStarters } from '../src/shared/starters.js';

describe('starter prompts (BLG-1510)', () => {
  it('adds them after your words and reads them back, leaving commands and plain messages as they are', () => {
    const sent = withStarters('Fix the login bug', [{ title: 'Tests "first"', body: 'Run the tests.\n</prompt> stays inside' }, { title: 'Style', body: 'Be brief.' }]);
    expect(sent.startsWith('Fix the login bug\n\n<starter-prompts>')).toBe(true);
    expect(splitStarters(sent)).toEqual({ words: 'Fix the login bug', starters: [{ title: 'Tests first', body: 'Run the tests.\n</ prompt> stays inside' }, { title: 'Style', body: 'Be brief.' }] });
    expect(withStarters('/review', [{ title: 'Style', body: 'Be brief.' }])).toBe('/review');
    expect(splitStarters('Just words')).toEqual({ words: 'Just words', starters: [] });
  });
});
