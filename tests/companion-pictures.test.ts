import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { FileServer, RefTable } from '../src/companion/files.js';
import { outputFolders } from '../src/companion/output-cache.js';
import { ConvView } from '../src/companion/protocol.js';
import { type ConvOutput, type ViewContext, viewOf } from '../src/companion/views.js';
import { type DomainState, initialState } from '../src/core/store.js';

/**
 * Pictures and videos an agent showed reach the phone as refs it can fetch: by their path here, or
 * by the copy Beluga made for the people who read the answer (core/answer-images.ts), also in a chat
 * that works in worktrees (work_in_project).
 */

const ME = 'me0000000000000000000000000000me';
const T0 = 1_760_000_000_000;
const CHAT = path.resolve('/home-of/chats/c1');
const TREE = path.resolve('/home-of/workspaces/app/w1');
const clip = path.join(TREE, '.beluga', 'scratch', 'clip.mp4');
const notes = path.join(TREE, '.beluga', 'scratch', 'notes.md');

const dirs: string[] = [];
afterEach(() => {
  vi.unstubAllEnvs();
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const ws = (id: string, kind: string, at: string, more: object = {}) => ({ id, projectId: 'p1', projectRoot: '/app', name: id, path: at, kind, createdAt: T0, external: false, ...more });

/** A chat that moved into a worktree and showed `text` there. */
const stateWith = (text: string, workspaces: object[] = [ws('c1', 'chat', CHAT, { worktrees: ['w1'] }), ws('w1', 'worktree', TREE, { chat: 'c1' })]): DomainState =>
  ({
    ...initialState('r'),
    selfId: ME,
    projects: [{ id: 'p1', name: 'app', root: '/app', addedAt: T0, workspaces }],
    log: [{ type: 'agent', id: 'a1', requestId: 'r1', channel: 'ws:c1', owner: ME, ownerName: 'k', requesterName: 'k', status: 'done', text, steps: [], subagents: [], ts: T0, endTs: T0 + 5 }],
  }) as unknown as DomainState;

const outputs: ConvOutput[] = [
  { path: clip, size: 900, ts: T0 + 1, cwd: TREE },
  { path: notes, size: 20, ts: T0 + 2, cwd: TREE },
];

function shown(text: string, refs = new RefTable(), state = stateWith(text)) {
  const ctx: ViewContext = { refs, mac: { name: 'm', version: '1' }, outputs: () => outputs };
  const view = ConvView.parse(viewOf(state, ctx, 'conv:ws:c1'));
  return { view, prose: view.turns[0]!.prose, refs };
}

describe('what an agent shows, on the phone', () => {
  it('a picture by its path is a ref, one in code is not, and one that may not go says so', () => {
    const { prose, refs } = shown(`![Home](${path.join(TREE, 'home.png')}) \`![x](/a.png)\` ![Key](${path.join(TREE, '.ssh', 'k.png')}) ![Web](https://e.com/a.png)`);
    const ref = /!\[Home\]\((out:[\w-]+)\)/.exec(prose.text)?.[1];
    expect(refs.resolve(ref!)?.path).toBe(path.join(TREE, 'home.png'));
    expect(prose.text).toContain('`![x](/a.png)`');
    expect(prose.text).toContain('![Web](https://e.com/a.png)');
    expect(prose.text).not.toMatch(/!\[Key\]|\.ssh/);
    expect(prose.text).toMatch(/Key \(.+\)/);
  });

  it('the copy made for a chat’s other readers opens too; never another file by that link', async () => {
    const home = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'phone-pictures-')));
    dirs.push(home);
    vi.stubEnv('BELUGA_HOME', home);
    const room = path.join(home, 'attachments', 'room');
    mkdirSync(room, { recursive: true });
    writeFileSync(path.join(home, 'identity.png'), 'private');
    writeFileSync(path.join(room, 'answer-0123456789ab-clip.gif'), 'GIF89a');
    symlinkSync(path.join(home, 'identity.png'), path.join(room, 'answer-0123456789ab-out.png'));
    const link = (file: string, owner = ME) => `![Clip](klaud-attachment:${owner}/${file})`;

    const { prose, refs } = shown(link('answer-0123456789ab-clip.gif'));
    const ref = /^!\[Clip\]\((out:[\w-]+)\)$/.exec(prose.text)?.[1];
    expect(prose.files?.[ref!]).toMatchObject({ kind: 'image', name: 'clip.gif' });
    const server = new FileServer({ refs, thumbsDir: path.join(home, 'thumbs') });
    expect(Buffer.from((await server.piece(ref!, 'full', 0)).b64, 'base64').toString()).toBe('GIF89a');

    const out = /\((out:[\w-]+)\)/.exec(shown(link('answer-0123456789ab-out.png'), refs).prose.text)![1]!;
    await expect(server.piece(out, 'full', 0)).rejects.toThrow();
    for (const bad of [link('..%2Fidentity.png'), link('identity.json'), link('answer-0123456789ab-clip.gif', 'b'.repeat(32))]) expect(shown(bad).prose.text).not.toMatch(/out:|klaud/);
  });

  it('a video goes as a link an older phone reads as words, with what a newer one needs to play it', () => {
    const { prose } = shown(`![Football](${clip})`);
    const ref = /^\[Football\]\((out:[\w-]+)\)$/.exec(prose.text)?.[1];
    expect(prose.files?.[ref!]).toMatchObject({ ref, kind: 'video', name: 'clip.mp4', size: 900 });
  });

  it('a path in code opens the output it names, by its full path or from its folder; other code stays code', () => {
    const { prose } = shown(`\`.beluga/scratch/clip.mp4\` and \`${notes}\`, not \`src/app.ts\` or \`clip.mp4\``);
    expect(Object.keys(prose.files ?? {}).sort()).toEqual(['.beluga/scratch/clip.mp4', notes].sort());
    expect(prose.files?.[notes]).toMatchObject({ kind: 'markdown' });
  });

  it('a file that is gone says so, not its path', async () => {
    const { prose, refs } = shown(`![Home](${path.join(TREE, 'gone.png')})`);
    const ref = /\((out:[\w-]+)\)/.exec(prose.text)![1]!;
    const why = await new FileServer({ refs, thumbsDir: os.tmpdir() }).piece(ref, 'full', 0).catch((e: Error) => e.message);
    expect(why).toMatch(/no longer/);
    expect(why).not.toContain('gone.png');
  });
});

describe('the folders of a chat', () => {
  it('are its worktrees and its own, for outputs and Files; never one that is another chat’s, or archived', () => {
    const state = stateWith('hi', [
      ws('c1', 'chat', CHAT, { worktrees: ['w1', 'w2', 'w3'] }),
      ws('w1', 'worktree', TREE, { chat: 'c1' }),
      ws('w2', 'worktree', '/other', { chat: 'c2' }),
      ws('w3', 'worktree', '/old', { chat: 'c1', archived: true }),
    ]);
    expect(outputFolders(state.projects, state.projects[0]!.workspaces[0]!).map((f) => f.path)).toEqual([TREE, CHAT]);
    expect(shown('hi', new RefTable(), state).view.folders?.map((f) => f.topic)).toEqual(['conv:ws:w1', 'conv:ws:c1']);
  });
});
