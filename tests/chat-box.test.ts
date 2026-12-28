import { describe, expect, it } from 'vitest';
import { plainChats, toChatBox } from '../packages/mac/src/chat/chat-box.js';

const OWNER = 'pK3-x_Q9aZ01bC2dE3fG4hI5jK6lM7nO';
const LOGIN = `${OWNER}/ws:wt-abc123`;
const NOTES = `${OWNER}/mac:assistant`;
const refs = new Map([
  ['Fix\u00a0login', LOGIN],
  ['Notes', NOTES],
]);
const refOf = (label: string): string | undefined => refs.get(label);

describe('a chat mention is written short in the message box', () => {
  it('goes out as the whole mention again, with its ref', () => {
    const boxed = toChatBox(`see @Fix login (chat: ${LOGIN}) and @Notes (chat: ${NOTES})`, () => undefined);
    expect(plainChats(boxed, refOf)).toBe(`see @Fix login (chat: ${LOGIN}) and @Notes (chat: ${NOTES})`);
  });
});
