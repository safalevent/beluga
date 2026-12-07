import { describe, expect, it } from 'vitest';
import { asComputerPlatform, computerWord, computerWords } from '../packages/companion/lib/computer-words.js';

/** The phone names your computer as what it is (Mac, PC, Linux), as the Mac app does (src/shared/assistant.ts). */
describe('the phone’s words for a computer', () => {
  it('a Mac, a PC, a Linux, and "computer" when it isn’t known', () => {
    expect([computerWord('macos'), computerWord('windows'), computerWord('linux'), computerWord(undefined)]).toEqual(['Mac', 'PC', 'Linux', 'computer']);
    expect(computerWords('windows')).toEqual({ word: 'PC', your: 'your PC', the: 'the PC', this: 'this PC', Your: 'Your PC', The: 'The PC', This: 'This PC', Title: 'PC' });
    expect(computerWords('linux').your).toBe('your Linux');
    expect([computerWords(undefined).Your, computerWords(undefined).Title]).toEqual(['Your computer', 'Computer']);
  });

  it('only a computer’s platform counts', () => {
    expect([asComputerPlatform('macos'), asComputerPlatform('android'), asComputerPlatform(7)]).toEqual(['macos', undefined, undefined]);
  });
});
