import { describe, expect, it } from 'vitest';
import {
  type SidebarSearchSources,
  chatHitOf,
  matchChats,
  searchesMessages,
} from '../packages/mac/src/layout/sidebar-search-model.js';
import { initialState } from '../src/core/store.js';
import type { Project, Workspace } from '../src/workspaces/types.js';

const ws = (id: string, name: string, extra: Partial<Workspace> = {}): Workspace => ({ id, name, kind: 'worktree', projectId: 'p', external: false, path: `/w/${id}`, branch: `feat/${id}`, ...extra }) as unknown as Workspace;
const project = (name: string, workspaces: Workspace[], extra: Partial<Project> = {}): Project => ({ id: 'p', name, root: '/r', workspaces, ...extra }) as unknown as Project;

const base = initialState('r');
const sources = (projects: Project[], extra: Partial<SidebarSearchSources> = {}): SidebarSearchSources => ({ projects, plans: base.plans, shared: [], prs: {}, ...extra });
const ids = (query: string, s: SidebarSearchSources): string[] => matchChats(query, s).map((m) => m.key);

describe('matchChats', () => {
  const all = sources([project('api', [ws('a', 'add-auth'), ws('b', 'fix-billing', { branch: 'hotfix/stripe' })])], {
    prs: { a: { number: 412, title: 'Rotate the tokens' } as never },
  });

  it('needs every word, each in any of the fields', () => {
    expect(ids('api billing', all)).toEqual(['ws:b']);
    expect(ids('api nothing', all)).toEqual([]);
  });

  it('finds archived worktrees, marked and after the others, and leaves out a project’s main folder', () => {
    const s = sources([project('api', [ws('a', 'old', { archived: true }), ws('m', 'old main', { kind: 'main' }), ws('b', 'bold')])]);
    expect(ids('old', s)).toEqual(['ws:b', 'ws:a']);
    expect(matchChats('old', s)[1]).toMatchObject({ archived: true });
  });
});

describe('searchesMessages', () => {
  it('searches a two-character Chinese word, which is a whole word', () => {
    expect(searchesMessages('通知')).toBe(true);
    expect(searchesMessages('通')).toBe(false);
  });
});

describe('chatHitOf', () => {
  it('turns an older computer’s message hit into a chat hit with its word marked', () => {
    const old = { channel: 'ws:a', place: 'api › a', who: 'k', text: 'we notify the user', at: 3, ts: 9, id: 'i1' };
    const hit = chatHitOf(old);
    expect(hit).toMatchObject({ channel: 'ws:a', place: 'api › a', ts: 9, count: 1, titleRanges: [] });
    const [e] = hit.excerpts;
    expect(e).toMatchObject({ id: 'i1', ts: 9, who: 'k' });
    expect(e!.ranges.map(([a, b]) => e!.text.slice(a, b))).toEqual(['notify']);
    const same = chatHitOf(hit);
    expect(same).toBe(hit);
  });
});

