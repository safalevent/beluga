import { describe, expect, it } from 'vitest';
import { redirectSystemPath } from '../packages/companion/app/+native-intent.js';
import { chatChipOf, chatLink, chatLinkOf, codeChatRefs, formatChatRef, isAddressableChannel, parseChatRef } from '../src/shared/chat-ref.js';
import { readInline } from '../src/shared/render/inline-model.js';

const OWNER = 'pK3-x_Q9aZ01bC2dE3fG4hI5jK6lM7nO';

const ADDRESSABLE = ['ws:wt-abc123', 'ws:chat-abc123', 'mac:assistant', 'mac:assistant:a1b2', 'sentinel-chat:main', 'sentinel-chat:a1b2'];
const REFUSED = ['room', `dm:${OWNER}`, 'group:friends', 'draft', '', 'ws:', 'ws:a/b', 'mac:assistant:', 'mac:assistant:A B', 'sentinel-chat:', 'task:abc', 'mac:other'];

describe('isAddressableChannel', () => {
  it.each(ADDRESSABLE)('accepts %s', (channel) => expect(isAddressableChannel(channel)).toBe(true));
  it.each(REFUSED)('refuses "%s"', (channel) => expect(isAddressableChannel(channel)).toBe(false));
});

describe('a ref as text', () => {
  it.each(ADDRESSABLE)('round-trips %s', (channel) => {
    const text = formatChatRef({ owner: OWNER, channel });
    expect(text).toBe(`${OWNER}/${channel}`);
    expect(parseChatRef(text!)).toEqual({ owner: OWNER, channel });
  });

  it.each(REFUSED)('does not format or parse channel "%s"', (channel) => {
    expect(formatChatRef({ owner: OWNER, channel })).toBeUndefined();
    expect(parseChatRef(`${OWNER}/${channel}`)).toBeUndefined();
  });

  it.each(['', 'short/ws:wt-1', '/ws:wt-1', `${OWNER}`, `${OWNER}/`, 'has space in it/ws:wt-1', `${OWNER}/ws:wt-1/more`])('does not parse "%s"', (text) => {
    expect(parseChatRef(text)).toBeUndefined();
  });

  it('does not format a bad owner', () => {
    expect(formatChatRef({ owner: 'no', channel: 'ws:wt-1' })).toBeUndefined();
  });
});

describe('a ref as a link', () => {
  it.each(ADDRESSABLE)('round-trips %s', (channel) => {
    const link = chatLink({ owner: OWNER, channel });
    expect(link).toBe(`beluga://chat/${OWNER}/${encodeURIComponent(channel)}`);
    expect(chatLinkOf(link!)).toEqual({ owner: OWNER, channel });
  });

  it('reads a channel that was not encoded', () => {
    expect(chatLinkOf(`beluga://chat/${OWNER}/mac:assistant:a1b2`)).toEqual({ owner: OWNER, channel: 'mac:assistant:a1b2' });
  });

  it.each(REFUSED)('makes no link for channel "%s"', (channel) => {
    expect(chatLink({ owner: OWNER, channel })).toBeUndefined();
    expect(chatLinkOf(`beluga://chat/${OWNER}/${encodeURIComponent(channel)}`)).toBeUndefined();
  });

  it.each([
    'beluga://chat',
    `beluga://chat/${OWNER}`,
    `beluga://chat/${OWNER}/`,
    `beluga://chat/${OWNER}/%E0%A4%A`,
    `beluga://chat/${OWNER}/ws%3Awt-1/more`,
    `beluga://chat/${OWNER}/ws%3Awt-1?x=1`,
    `beluga://chat/${OWNER}/ws%3Awt-1#x`,
    `beluga://device/${OWNER}/ws%3Awt-1`,
    `https://chat/${OWNER}/ws%3Awt-1`,
    'not a link',
  ])('reads nothing from %s', (url) => {
    expect(chatLinkOf(url)).toBeUndefined();
  });
});

describe('a chat as an inline element', () => {
  it.each(ADDRESSABLE)('reads chat:<owner>/%s', (channel) => {
    expect(readInline(`chat:${OWNER}/${channel}`)).toEqual({ kind: 'chat', ref: { owner: OWNER, channel } });
  });

  it.each(['chat:nonsense', `chat:${OWNER}/room`, `chat:${OWNER}/dm:${OWNER}`, `chat:${OWNER}/group:x`, `chat:${OWNER}/draft`, 'chat:'])('stays code: %s', (text) => {
    expect(readInline(text)).toBeUndefined();
  });
});

describe('a chat named in a message, as an inline element (the chip on both screens, BLG-306)', () => {
  it('each mention becomes its inline code, which reads as the chat', () => {
    const out = codeChatRefs(`see @Login fix (chat: ${OWNER}/ws:wt-abc123) and @Notes (chat: ${OWNER}/mac:assistant) now`);
    expect(out).toBe(`see \`chat:${OWNER}/ws:wt-abc123\` and \`chat:${OWNER}/mac:assistant\` now`);
    expect(readInline(`chat:${OWNER}/ws:wt-abc123`)).toEqual({ kind: 'chat', ref: { owner: OWNER, channel: 'ws:wt-abc123' } });
  });

  it('a bare ref becomes its inline code too, without the punctuation after it', () => {
    expect(codeChatRefs(`send to ${OWNER}/ws:wt-9d87882a-26a: stop here`)).toBe(`send to \`chat:${OWNER}/ws:wt-9d87882a-26a\`: stop here`);
    expect(codeChatRefs(`${OWNER}/mac:assistant.`)).toBe(`\`chat:${OWNER}/mac:assistant\`.`);
    expect(codeChatRefs(`(see chat:${OWNER}/sentinel-chat:main)`)).toBe(`(see \`chat:${OWNER}/sentinel-chat:main\`)`);
  });

  it('words with no ref, and a ref that is no chat’s, stay as they are', () => {
    expect(codeChatRefs('plain words @someone')).toBe('plain words @someone');
    expect(codeChatRefs(`@Room (chat: ${OWNER}/room)`)).toBe(`@Room (chat: ${OWNER}/room)`);
    expect(codeChatRefs(`${OWNER}/room and short/ws:wt-1`)).toBe(`${OWNER}/room and short/ws:wt-1`);
  });

  it('leaves a ref inside a path, a URL, a word, code or a link as it is', () => {
    const left = [
      `/Users/me/${OWNER}/ws:wt-abc123`,
      `${OWNER}/ws:wt-abc123/more`,
      `https://x.dev/${OWNER}/ws:wt-abc123`,
      `x.${OWNER}/ws:wt-abc123`,
      `\`${OWNER}/ws:wt-abc123\``,
      `\`chat:${OWNER}/ws:wt-abc123\``,
      `[it](beluga://chat/${OWNER}/ws%3Awt-abc123)`,
      `[${OWNER}/ws:wt-abc123](https://x.dev)`,
    ];
    for (const text of left) expect(codeChatRefs(text)).toBe(text);
  });

  it('leaves fenced code alone', () => {
    const text = ['```', `${OWNER}/ws:wt-abc123`, '```', `${OWNER}/ws:wt-abc123`].join('\n');
    expect(codeChatRefs(text)).toBe(['```', `${OWNER}/ws:wt-abc123`, '```', `\`chat:${OWNER}/ws:wt-abc123\``].join('\n'));
  });
});

describe('what a chip shows', () => {
  it('says another person’s chat is private, with no title, and opens nothing', () => {
    expect(chatChipOf({ title: 'never shown', state: 'removed', ownership: 'unknown' })).toEqual({ label: 'Private chat', opens: false });
  });

  it('offers a knock on a friend’s chat, then waits, and never in the label (it goes into messages)', () => {
    const chat = (waiting?: string) => chatChipOf({ title: 'never shown', state: 'removed', ownership: 'unknown', knock: { name: 'mia', ...(waiting ? { waiting } : {}) } });
    expect([chat(), chat('ck_1')].map((c) => [c.label, c.opens, c.knock?.waiting])).toEqual([['Private chat', false, false], ['Private chat', false, true]]);
    expect(JSON.stringify([chat(), chat('ck_1')])).not.toContain('never shown');
    // Let in: its title, and it opens.
    expect(chatChipOf({ title: 'their-work', state: 'idle', ownership: 'shared' })).toEqual({ label: 'their-work', opens: true });
  });
});

describe('a link arriving on the phone', () => {
  const route = (path: string) => redirectSystemPath({ path, initial: false });

  it('goes to /chat-link with the channel encoded', () => {
    const got = route(`beluga://chat/${OWNER}/${encodeURIComponent('mac:assistant:a1b2')}`);
    expect(got).toBe(`/chat-link?ref=${encodeURIComponent(`${OWNER}/mac:assistant:a1b2`)}`);
  });

  it.each([`beluga://chat/${OWNER}/room`, `beluga://chat/${OWNER}`, 'beluga://chat/', `beluga://chat/${OWNER}/%E0%A4%A`])('goes nowhere for %s', (path) => {
    expect(route(path)).toBeNull();
  });
});
