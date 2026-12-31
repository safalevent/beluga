import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { prTouches } from '../src/agent/pr-commands.js';
import { ChatPrs, withLink } from '../src/core/chat-prs.js';
import { Store, initialState } from '../src/core/store.js';
import { prCadence } from '../src/core/workbench.js';
import type { PullRequest } from '../src/core/work-store.js';
import type { ChatPrLink, Project } from '../src/workspaces/types.js';

const HOME = path.resolve('/work');
const touched = (command: string) => prTouches(command, HOME).touches;

describe('the pull requests a command works on', () => {
  it('finds a review, a checkout and a merge, with the repository or the folder it is in', () => {
    const clone = path.join(HOME, 'land-939');
    expect(touched('cd land-939 && gh pr merge --squash --body "for 12" 939 2>&1 | tail -3')).toEqual([{ number: 939, dir: clone }]);
    expect(prTouches('git clone x land-939 && cd land-939', HOME).cwd).toBe(clone);
    expect(touched('gh pr review https://github.com/ratel-ai/ratel/pull/939 --approve')).toEqual([{ number: 939, repo: 'https://github.com/ratel-ai/ratel', dir: HOME }]);
    expect(touched("# don't wait\ngh pr diff 939 -R ratel-ai/ratel")).toEqual([{ number: 939, repo: 'ratel-ai/ratel', dir: HOME }]);
    expect(touched('git -C land-939 fetch origin pull/939/head:pr-939')).toEqual([{ number: 939, dir: clone }]);
    expect(touched('gh api -X PUT repos/ratel-ai/ratel/pulls/939/merge')).toEqual([{ number: 939, repo: 'ratel-ai/ratel', dir: HOME }]);
    expect(touched('gh api --method POST repos/ratel-ai/ratel/actions/runs/77/approve')).toEqual([{ run: 77, repo: 'ratel-ai/ratel', dir: HOME }]);
  });

  it('leaves out one that is only read about or mentioned', () => {
    for (const command of [
      'gh pr view 939 --comments',
      'gh pr checks 939; gh pr list',
      'echo "see https://github.com/ratel-ai/ratel/pull/939, then gh pr merge 939"',
      "cat > notes.md <<'EOF'\ngh pr merge 939\nEOF",
      'gh issue create --title x --body "after:\ngh pr merge 939"',
      'gh api repos/ratel-ai/ratel/pulls/939/reviews',
      'gh pr merge $N',
    ])
      expect(touched(command), command).toEqual([]);
  });
});

describe('a chat that works on a pull request', () => {
  const REPO = 'github.com/ratel-ai/ratel';
  const open: PullRequest = { number: 939, url: `https://${REPO}/pull/939`, state: 'OPEN', title: 'Faster search', draft: false, checks: 'pending' };

  function rig(links: readonly ChatPrLink[]) {
    const chat = { id: 'c1', kind: 'chat', projectId: 'chats', chatPrs: links };
    const list = [{ id: 'chats', name: 'Chats', root: '', workspaces: [chat] }, { id: 'p1', name: 'ratel', root: '/code/ratel', origin: 'git@github.com:Ratel-AI/ratel.git', workspaces: [] }] as unknown as Project[];
    const store = new Store(initialState('t', 'ask'));
    const clock = { now: 1_000_000 };
    const github = new Map<number, PullRequest>([[939, open]]);
    const asked: number[] = [];
    const prs = new ChatPrs({
      store,
      manager: { list, find: () => chat as never, setChatPrLinks: (_id, next) => void (chat.chatPrs = next) },
      cadence: (pr, now) => prCadence(pr, undefined, now),
      now: () => clock.now,
      look: async (_repo, number) => (asked.push(number), github.has(number) ? { pr: github.get(number)!, into: 'main' } : undefined),
      numberOfRun: async (_repo, run) => (run === 77 ? 939 : undefined),
    });
    return { prs, chat, clock, github, asked, shown: () => store.getState().chatPrs['c1'] ?? [] };
  }

  it('shows its project and checks while open, then the merge commit its pipeline runs on', async () => {
    const r = rig([{ repo: REPO, number: 939, at: 1 }]);
    await r.prs.tick();
    expect(r.shown()).toEqual([{ projectId: 'p1', repo: REPO, into: 'main', pr: open }]);
    await r.prs.tick();
    expect(r.asked).toHaveLength(1);

    // It merged it just now: GitHub is asked at once, not when the checks would be looked at next.
    r.github.set(939, { ...open, state: 'MERGED', checks: 'passing', mergeCommit: 'abc1234' });
    r.clock.now += 1_000;
    r.chat.chatPrs = withLink(r.chat.chatPrs, { repo: REPO, number: 939, at: r.clock.now });
    r.clock.now += 1_000;
    await r.prs.tick();
    expect(r.shown()).toMatchObject([{ projectId: 'p1', pr: { state: 'MERGED', mergeCommit: 'abc1234' } }]);
    r.clock.now += 3_600_000;
    await r.prs.tick();
    expect(r.asked).toHaveLength(2);
  });

  it('finds the pull request of a run it started, and drops links that lead to none', async () => {
    const r = rig([{ repo: REPO, run: 5, at: 1 }, { repo: REPO, number: 4, at: 1 }, { repo: REPO, run: 77, at: 1 }]);
    await r.prs.tick();
    await r.prs.tick();
    expect(r.chat.chatPrs).toEqual([{ repo: REPO, number: 939, at: 1 }]);
    expect(r.shown().map((c) => c.pr.number)).toEqual([939]);
  });
});
