import { describe, expect, it } from 'vitest';
import { nameAmongWorktrees, severalWorktreesOf, shownWorktreeOf } from '../src/ui/workspace-models.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

const ws = (id: string, projectId: string, more: Partial<Workspace> = {}): Workspace => ({ id, projectId, name: id, kind: 'worktree', path: `/w/${id}`, createdAt: 0, ...more }) as Workspace;
const project = (id: string, workspaces: Workspace[]): Project => ({ id, name: `${id}-app`, root: `/${id}`, base: 'main', workspaces }) as unknown as Project;

/** A chat working in web and api, in the order given; `api` says how the api worktree is. */
function chatWith(api: Partial<Workspace> = {}, more: Workspace[] = []) {
  const chat = ws('chat', 'web', { kind: 'chat', worktrees: ['w1', 'a1', ...more.map((w) => w.id)] });
  const projects = [project('web', [chat, ws('w1', 'web', { chat: 'chat', branch: 'fix' }), ...more]), project('api', [ws('a1', 'api', { chat: 'chat', branch: 'fix', ...api })])];
  return { chat, projects, find: (id: string) => projects.flatMap((p) => p.workspaces).find((w) => w.id === id)! };
}

describe('a chat with several worktrees', () => {
  it('shows the one you picked, and its working folder once that one is gone', () => {
    const { chat, projects } = chatWith();
    expect(shownWorktreeOf(projects, chat, undefined)?.id).toBe('w1');
    expect(shownWorktreeOf(projects, chat, 'a1')?.id).toBe('a1');
    const archived = chatWith({ archived: true });
    expect(shownWorktreeOf(archived.projects, archived.chat, 'a1')?.id).toBe('w1');
  });

  it('names each so a commit can’t be taken for another’s: the project, and the branch where two share one', () => {
    const two = chatWith();
    expect(severalWorktreesOf(two.projects, two.chat).map((w) => w.name)).toEqual(['web-app', 'api-app']);
    const three = chatWith({}, [ws('w2', 'web', { chat: 'chat', branch: 'docs' })]);
    expect(severalWorktreesOf(three.projects, three.chat).map((w) => w.name)).toEqual(['web-app · fix', 'api-app', 'web-app · docs']);
  });

  it('with one left there is nothing to tell apart', () => {
    const { chat, projects, find } = chatWith({ archived: true });
    expect(severalWorktreesOf(projects, chat)).toEqual([]);
    expect(nameAmongWorktrees(projects, find('w1'))).toBeUndefined();
  });
});
