import { describe, expect, it } from 'vitest';
import { parseInput } from '../src/core/mentions.js';
import type { FsEntry, PeerInfo } from '../src/protocol.js';
import { chatLinksToMentions, chatMention, parseChatRef } from '../src/shared/chat-ref.js';
import { linkMentions, parseMentionHref, resolveMention, splitMentions, type MentionWorld } from '../packages/mac/src/chat/mentions.js';
import { mentionDir, typedMention } from '../src/ui/suggest.js';

/** "@mia", "@bob-api", "@add-auth", "@src/", "@src/auth.ts": pills when they name someone or something. */

const entry = (name: string, dir: boolean): FsEntry => ({ name, dir, size: 0 }) as FsEntry;
const tree: Record<string, FsEntry[]> = { '': [entry('src', true), entry('README.md', false), entry('.env', false)], src: [entry('auth.ts', false), entry('routes', true)] };
const world: MentionWorld = {
  friends: [{ name: 'mia', peerId: 'mia-peer-0001' }, { name: 'Zoë Ray', peerId: 'zoe-peer-0001' }],
  peers: [{ name: 'bob', peerId: 'bob-peer-0001' }],
  projects: [{ name: 'bob-api', id: 'p1' }],
  workspaces: [{ label: '@add-auth', id: 'w1' }],
  entries: (dir) => tree[dir],
};

describe('what a mention names', () => {
  it('friends, Claudes, projects, worktrees, folders and files; anything else is just text', () => {
    expect(resolveMention('mia', world)).toEqual({ kind: 'friend', label: 'mia', id: 'mia-peer-0001' });
    expect(resolveMention('ZoëRay', world)).toEqual({ kind: 'friend', label: 'Zoë Ray', id: 'zoe-peer-0001' });
    expect(resolveMention('claude:bob', world)).toEqual({ kind: 'claude', label: 'bob’s agent', id: 'bob-peer-0001' });
    expect(resolveMention('bob-api', world)).toEqual({ kind: 'project', label: 'bob-api', id: 'p1' });
    expect(resolveMention('add-auth', world)).toEqual({ kind: 'workspace', label: 'add-auth', id: 'w1' });
    expect(resolveMention('src/', world)).toEqual({ kind: 'folder', label: 'src/', path: 'src/' });
    expect(resolveMention('src/auth.ts', world)).toEqual({ kind: 'file', label: 'src/auth.ts', path: 'src/auth.ts' });
    expect(resolveMention('README.md', world)).toMatchObject({ kind: 'file' });
    for (const nothing of ['nobody', 'src/missing.ts', 'README.md/', '../etc/passwd', '/etc/hosts']) expect(resolveMention(nothing, world)).toBeUndefined();
  });

  it('cuts a message into text and pills, leaving punctuation and e-mail addresses alone', () => {
    expect(splitMentions('hey @mia, check @src/auth.ts! mail me@mia.dev', world)).toEqual([
      { text: 'hey ' },
      { raw: '@mia', ref: { kind: 'friend', label: 'mia', id: 'mia-peer-0001' } },
      { text: ', check ' },
      { raw: '@src/auth.ts', ref: { kind: 'file', label: 'src/auth.ts', path: 'src/auth.ts' } },
      { text: '! mail me@mia.dev' },
    ]);
  });

  it('becomes a link the message draws as a pill; code stays code', () => {
    const md = linkMentions('@mia look at @bob-api\n```\n@mia in code\n```\nand `@mia` inline', world);
    const [first, ...rest] = md.split('\n');
    expect(first).toMatch(/^\[@mia\]\(beluga-mention:[^)]+\) look at \[@bob-api\]\(beluga-mention:[^)]+\)$/);
    expect(rest).toEqual(['```', '@mia in code', '```', 'and `@mia` inline']);
    const href = /\((beluga-mention:[^)]+)\)/.exec(first!)![1]!;
    expect(parseMentionHref(href)).toEqual({ kind: 'friend', label: 'mia', id: 'mia-peer-0001' });
    expect(parseMentionHref('beluga-mention:%7Bnope')).toBeUndefined();
  });
});

describe('a chat in the words', () => {
  const ref = 'peer-owner-0001/ws:wt-login';

  it('is written from a title that cannot break it', () => {
    expect(chatMention('Fix (the) @login\nnow', parseChatRef(ref)!)).toBe(`@Fix the login now (chat: ${ref})`);
    expect(chatMention('  ()  ', parseChatRef(ref)!)).toBe(`@Chat (chat: ${ref})`);
    expect(chatMention('Fix', { owner: 'x', channel: 'room' })).toBeUndefined();
  });

  it('a pasted link becomes one; other links and links in Markdown stay', () => {
    const link = `beluga://chat/peer-owner-0001/${encodeURIComponent('ws:wt-login')}`;
    const titleOf = (): string => 'Fix login';
    expect(chatLinksToMentions(link, titleOf)).toBe(`@Fix login (chat: ${ref}) `);
    expect(chatLinksToMentions(`see ${link}, and ${link}.`, titleOf)).toBe(`see @Fix login (chat: ${ref}), and @Fix login (chat: ${ref}).`);
    for (const stays of [`[x](${link})`, `x${link}`, 'beluga://chat/peer-owner-0001/room', 'https://example.com', 'no link']) expect(chatLinksToMentions(stays, titleOf)).toBeUndefined();
  });

  it('at the start of a message is no person to ask', () => {
    const peers = [{ peerId: 'me', name: 'me', agent: true, shares: [] }, { peerId: 'b', name: 'Fix', agent: true, shares: [] }] as unknown as PeerInfo[];
    expect(parseInput(`@Fix the login (chat: ${ref}) what happened?`, 'me', peers)).toMatchObject({ kind: 'chat', text: `@Fix the login (chat: ${ref}) what happened?` });
    expect(parseInput(`@Fix (chat: ${ref}) what happened?`, 'me', peers)).toMatchObject({ kind: 'chat' });
    expect(parseInput(`@claude @Fix the login (chat: ${ref}) what happened?`, 'me', peers)).toMatchObject({ kind: 'agent', prompt: `@Fix the login (chat: ${ref}) what happened?`, unknown: [] });
    expect(parseInput('@Fix what happened?', 'me', peers)).toMatchObject({ kind: 'agent', prompt: 'what happened?' });
  });
});

describe('typing a mention', () => {
  it('knows what is being typed and which folder to list', () => {
    expect(typedMention('ask @src/au')).toBe('src/au');
    expect(typedMention('no mention')).toBeUndefined();
    expect(mentionDir('look at @src/au')).toBe('src');
    expect(mentionDir('@RE')).toBe('');
    expect(mentionDir('@claude:bob')).toBeUndefined();
    expect(mentionDir('@../x')).toBeUndefined();
  });
});
