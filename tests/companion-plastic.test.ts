import { mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { branchStep } from '../src/companion/branch-steps.js';
import { RefTable } from '../src/companion/files.js';
import { type MergeBook, merge, resolve } from '../src/companion/merge.js';
import { ConvView, type MergeView } from '../src/companion/protocol.js';
import { type ViewContext, viewOf } from '../src/companion/views.js';
import type { Session } from '../src/core/session.js';
import { ShareService } from '../src/core/shares.js';
import { type DomainState, Store, initialState } from '../src/core/store.js';
import { WorkspaceController } from '../src/core/workspace-controller.js';
import { WorkspaceManager } from '../src/workspaces/manager.js';
import { mergeTask } from '../src/workspaces/plastic-tasks.js';
import { WorkspaceStore } from '../src/workspaces/store.js';
import type { Workspace } from '../src/workspaces/types.js';
import { fakeCm } from './fake-cm.js';

/** What the phone is told about a Plastic task (B22-22): its card, its steps, and why a merge was refused. */

const dirs: string[] = [];
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

const task = (over: object): Workspace => ({ id: 'w', projectId: 'p', projectRoot: '/game', kind: 'worktree', name: 'hud', path: '/t', branch: '/main/dev/beluga-hud', base: '/main/dev', plasticTask: { rep: 'r', baseCs: 1, workspace: 'hud' }, ...over }) as unknown as Workspace;
const stateWith = (ws: Workspace): DomainState => {
  const project = { id: 'p', name: 'game', root: '/game', base: '/main/dev', plastic: { native: true, branch: '/main/dev' }, workspaces: [ws] };
  return { ...initialState('test', 'ask'), projects: [project] } as unknown as DomainState;
};
const ctx: ViewContext = { refs: new RefTable(() => 'ref'), mac: { name: 'PC', version: '1' } };
const band = (ws: Workspace) => ConvView.parse(viewOf(stateWith(ws), ctx, 'conv:ws:w')).branch;
const pending = (waiting: number, inMain: number) => task({ branch: undefined, plasticTask: { rep: 'r', baseCs: 1, workspace: 'hud', pendingMode: { laid: {} } }, status: { changed: waiting + inMain, ahead: 0, behind: 0, pendingMode: { waiting, inMain } } });
/** Steps only a GitHub (or git remote) project can do: never on a Plastic task's card. */
const GITHUB = ['pr', 'pr_draft', 'pr_own', 'pr_original', 'pr_claude', 'push', 'merge_pr', 'merge_auto', 'merge_admin', 'cancel_auto', 'update_branch', 'mark_ready', 'rerun_checks', 'fix_checks', 'resolve_pr', 'open_pr', 'update_main', 'continue_after_merge'];

describe('a Plastic task on the phone', () => {
  it('its card has the PC’s steps for its kind, and nothing only GitHub can do', () => {
    const own = band(task({ status: { changed: 2, ahead: 1, behind: 0 } }))!;
    expect(own.steps?.map((s) => s.id)).toEqual(expect.arrayContaining(['commit', 'merge', 'plastic_review']));
    // Pending changes (no branch of its own): it has a card too, first putting its work in the main folder, then Check In….
    const waiting = band(pending(2, 0))!;
    expect(waiting.next?.id).toBe('land');
    const inMain = band(pending(0, 2))!;
    expect([inMain.label, inMain.next?.id]).toEqual(['Pending in main folder', 'checkin_pending']);
    // Straight to its base, no branch: it lands there, and Work on a Branch moves it onto one of its own (B22-102).
    const straight = band(task({ branch: undefined, landOnBase: true, status: { changed: 1, ahead: 0, behind: 0 } }))!;
    expect(straight.next?.id).toBe('land');
    expect(straight.steps?.some((s) => s.id === 'land_off')).toBe(true);
    for (const b of [own, waiting, inMain, straight]) expect(b.steps?.filter((s) => GITHUB.includes(s.id)) ?? []).toEqual([]);
  });

  it('a check-in the computer refused is not told as done', async () => {
    let done: boolean | undefined;
    const s = { store: { getState: () => ({ conflicts: {} }) }, workspaces: { manager: { find: () => task({}) }, commit: async () => done } } as unknown as Session;
    expect(await branchStep(s, 'conv:ws:w', 'commit')).toMatchObject({ ok: false, message: expect.stringContaining('Not checked in') });
    done = true;
    expect(await branchStep(s, 'conv:ws:w', 'commit')).toEqual({ ok: true, message: 'Checked in' });
  });

  it('Check In checks in with the draft its step shows: the owner’s own text, else the agent’s message, else the task’s name (B22-111)', async () => {
    const said: string[] = [];
    let ws = pending(0, 1);
    const s = { store: { getState: () => ({ conflicts: {} }) }, workspaces: { manager: { find: () => ws }, checkInPending: async (_: string, comment: string) => (said.push(comment), true) } } as unknown as Session;
    for (const checkinDraft of [{ agent: 'Add a jump', mine: 'JMP-1 Add a jump', newer: true }, { agent: 'Add a jump' }, undefined]) {
      ws = { ...pending(0, 1), ...(checkinDraft ? { checkinDraft } : {}) } as Workspace;
      expect(await branchStep(s, 'conv:ws:w', 'checkin_pending')).toMatchObject({ ok: true });
      if (checkinDraft) expect(band(ws)!.steps!.find((x) => x.id === 'checkin_pending')!.hint).toContain(said.at(-1));
    }
    expect(said).toEqual(['JMP-1 Add a jump', 'Add a jump', 'hud']);
  });
});

describe('a Plastic merge the phone started', () => {
  const t = { dir: '/p/tasks/hud', branch: '/main/dev/beluga-hud', into: '/main/dev', comment: 'HUD' };
  const book = (): MergeBook => {
    const m = new Map<string, MergeView>();
    return { get: (id) => m.get(id), set: (id, v) => void (v ? m.set(id, v) : m.delete(id)) };
  };
  /** The PC's own merge (WorkspaceController), its Plastic merge answered by a fake cm. */
  const phoneMerge = async (answer: (args: readonly string[]) => string | undefined): Promise<MergeView> => {
    const home = mkdtempSync(path.join(os.tmpdir(), 'beluga-companion-plastic-'));
    dirs.push(home);
    const store = new Store(initialState('room'));
    const ctl = new WorkspaceController({ manager: new WorkspaceManager(new WorkspaceStore(home)), store, shares: new ShareService([]), selfId: () => 'me', toast: () => undefined, intend: () => undefined, askClaude: () => undefined, claudeHome: home });
    const ws = task({});
    const { cm } = fakeCm(answer);
    Object.assign(ctl.manager, { find: (id: string) => (id === 'w' ? ws : undefined), merge: () => mergeTask(cm, t) });
    return merge({ store, workspaces: ctl } as unknown as Session, book(), 'conv:ws:w');
  };

  it('a locked file: the phone says why, in cm’s words', async () => {
    const view = await phoneMerge((args) => {
      if (args[0] === 'merge' && args.includes('--merge')) throw new Error('The item /Assets/world.bin is locked by kayra on another workspace\nError: merge failed');
      return '';
    });
    expect(view).toMatchObject({ phase: 'blocked', why: expect.stringContaining('world.bin is locked') });
  });

  it('a binary changed on both sides: a conflict naming the file, and nothing merged', async () => {
    const view = await phoneMerge((args) => {
      if (args[0] === 'merge') return 'The file /Assets/pic.png needs to be merged from cs:9 to cs:8 base cs:7. Changed by both contributors.\n';
      if (args[0] === 'status') return '/main/dev/beluga-hud@r (cs:9 - head)\n';
      return args[0] === 'cat' ? '\x89PNG\0\x01' : '';
    });
    expect(view).toMatchObject({ phase: 'conflicts', conflicts: ['pic.png'] });
  });
  it('a binary changed on both sides: asked to resolve, the phone says the side is picked on the computer, by its name', async () => {
    const pcWords = 'Assets/pic.png changed on both /main/dev/beluga-hud and /main/dev and can’t be merged as text: pick which side to keep for each (Resolve Conflicts…), or merge /main/dev into /main/dev/beluga-hud in the Plastic client';
    const s = { store: { getState: () => ({ conflicts: { w: ['Assets/pic.png'] } }) }, workspaces: { manager: { find: () => task({}) }, askClaudeToMerge: async () => pcWords } } as unknown as Session;
    const view = await resolve(s, book(), 'conv:ws:w', 'Studio PC');
    expect(view).toMatchObject({ phase: 'blocked', why: expect.stringContaining('pick which side to keep for each on Studio PC (Resolve Conflicts… in this task there), or merge /main/dev into') });
  });
});
