import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AgentBackend, AgentRunInput } from '../src/agent/types.js';
import { AgentHost } from '../src/core/agent-host.js';
import type { Issue } from '../src/core/board/model.js';
import { Store, initialState } from '../src/core/store.js';
import { waitFor } from './helpers.js';
import { TASK_LINK_SCHEME, type TaskMention, explainTaskMentions, linkTaskKeys, splitTaskKeys, taskByKey, taskKeysAsMentions } from '../src/shared/task-refs.js';
import { readInline } from '../src/shared/render/inline-model.js';
import { stripCode } from '../src/companion/strip.js';
import { matchTasks } from '../src/ui/mention-rank.js';
import { suggest } from '../src/ui/suggest.js';

/** "@BLG-24" names a task on the board (BLG-56): suggested as you type, a chip once it's there. */

const t = (key: string, title: string, status = 'todo', open = true): TaskMention => ({ key, title, status, open });
const tasks: TaskMention[] = [
  t('BLG-2', 'Pair a phone'),
  t('BLG-20', 'Dark mode for the board', 'done', false),
  t('BLG-24', 'Fix the login redirect', 'in_progress'),
  t('BLG-240', 'Login with a passkey'),
  t('BLG-9', 'Buy coffee developer option'),
  t('OPS-24', 'Rotate the deploy keys'),
];
const keys = (typed: string): string[] => matchTasks(typed, tasks).map((x) => x.item.key);

describe('which tasks a typed "@…" may mean', () => {
  it('did you mean: no dash, lower case, or the number alone', () => {
    expect(keys('BLG24')[0]).toBe('BLG-24');
    expect(keys('blg-24')[0]).toBe('BLG-24');
    expect(keys('blg24')[0]).toBe('BLG-24');
    // The number alone: every project's task with that number (Ready ones first), then longer numbers.
    expect(keys('24')).toEqual(['OPS-24', 'BLG-24', 'BLG-240']);
    expect(keys('bl24')[0]).toBe('BLG-24');
  });

  it('an exact key in any case names its task; anything else names none', () => {
    expect(taskByKey('blg-24', tasks)?.title).toBe('Fix the login redirect');
    expect(taskByKey('BLG24', tasks)).toBeUndefined();
    expect(taskByKey('BLG-99', tasks)).toBeUndefined();
  });

  it('a key a task had before (renumbered by sync) still names it, and a key now in use wins (BLG-1205)', () => {
    const renamed: TaskMention[] = [
      { key: 'ENG-5', title: 'Webhooks', status: 'todo', aliases: ['ENG-3'] },
      { key: 'ENG-7', title: 'Other', status: 'todo' },
    ];
    expect(taskByKey('@eng-3'.slice(1), renamed)?.title).toBe('Webhooks');
    expect(taskByKey('ENG-5', renamed)?.title).toBe('Webhooks');
    expect(taskByKey('ENG-7', [{ key: 'ENG-9', title: 'Had it once', status: 'todo', aliases: ['ENG-7'] }, ...renamed])?.title).toBe('Other');
  });
});

describe('the "@" list offers tasks', () => {
  const ctx = { peers: [], selfId: 'me', tasks, friends: [{ name: 'mia', online: true }] };

  it('in a Tasks section after people, each completing to its key', () => {
    const list = suggest('look at @BLG-2', ctx);
    expect(list.map((s) => s.label)).toEqual(['@BLG-2', '@BLG-240', '@BLG-24', '@BLG-20']);
    expect(list[2]).toMatchObject({ value: 'look at @BLG-24 ', hint: 'Fix the login redirect', task: { key: 'BLG-24', status: 'in_progress' } });
    expect(suggest('@bl24', ctx)[0]).toMatchObject({ value: '@BLG-24 ' });
    const mixed = suggest('@mi', { ...ctx, tasks: [t('BLG-3', 'Mirror the menu')] });
    expect(mixed.map((s) => [s.label, Boolean(s.task)])).toEqual([['@mia', false], ['@claude:mia', false], ['@BLG-3', true]]);
  });
});

describe('what Claude reads', () => {
  const find = (key: string) => tasks.find((x) => x.key === key);

  it('keeps "@BLG-24" and says which task it is', () => {
    expect(explainTaskMentions('Look at @BLG-24, and @blg-9.', find)).toBe('Look at @BLG-24 (task: Fix the login redirect), and @blg-9 (task: Buy coffee developer option).');
    expect(explainTaskMentions('(@OPS-24)', find)).toBe('(@OPS-24 (task: Rotate the deploy keys))');
  });

  it('leaves unknown keys, e-mail addresses, code and what is already explained alone', () => {
    expect(explainTaskMentions('@BLG-99 and me@BLG-24', find)).toBe('@BLG-99 and me@BLG-24');
    expect(explainTaskMentions('```\n@BLG-24\n```', find)).toBe('```\n@BLG-24\n```');
    const once = explainTaskMentions('@BLG-24', find);
    expect(explainTaskMentions(once, find)).toBe(once);
    expect(explainTaskMentions('no mentions', find)).toBe('no mentions');
  });
});

describe('your Claude, asked about a task', () => {
  it('reads "@BLG-24 (task: …)" while the chat keeps what you wrote', async () => {
    const store = new Store(initialState('room', 'auto'));
    const issue = { id: 'i1', key: 'BLG-24', number: 24, projectId: 'p', title: 'Fix the login redirect', status: 'todo' } as unknown as Issue;
    store.dispatch({ type: 'board_init', state: { enabled: true, issues: [issue], projects: {}, autoTasks: false } });
    const runs: AgentRunInput[] = [];
    const agent: AgentBackend = { run: async (input: AgentRunInput) => (runs.push(input), 'ok') };
    const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-task-mention-'));
    const host = new AgentHost({
      store,
      selfId: () => 'me',
      send: () => true,
      agent: () => agent,
      shares: {} as never,
      sharing: { recipients: () => [], sharedFor: () => undefined, canPost: () => true } as never,
      people: {} as never,
      questions: { track: () => undefined, ask: async () => ({ kind: 'skip' }), cancelAll: () => undefined, cancelChannel: () => undefined } as never,
      toast: () => undefined,
      system: () => undefined,
      approvalTimeoutMs: () => 60_000,
      refreshUsage: async () => undefined,
      workspaces: { place: () => ({ cwd: dir, additionalDirectories: [], autoEdit: true, onSession: () => undefined }), refreshWorkspace: async () => undefined, manager: { list: [] } } as never,
    });
    await host.onAgentRequest('me', { kind: 'agent_request', requestId: 'r1', prompt: 'finish @BLG-24 today', viaAgent: false, channel: 'ws:w1', urgent: false, plan: false });
    await waitFor(() => runs.length === 1);
    expect(runs[0]!.prompt).toBe('finish @BLG-24 (task: Fix the login redirect) today');
  });
});

describe('bare task keys in an answer', () => {
  const board = new Set(['BLG-72', 'BLG-73']);
  const has = (k: string): boolean => board.has(k);
  const link = (k: string): string => `[${k}](beluga-task:${k})`;

  it('turns a key the board has into a chip, in bold and in a list', () => {
    expect(linkTaskKeys('**BLG-72: image chips**', has)).toBe(`**${link('BLG-72')}: image chips**`);
    expect(linkTaskKeys('- fixed (BLG-73), and BLG-72.', has)).toBe(`- fixed (${link('BLG-73')}), and ${link('BLG-72')}.`);
  });

  it('leaves unknown keys, look-alikes and lower case alone', () => {
    expect(linkTaskKeys('BLG-99, UTF-8, blg-72, XBLG-72, BLG-720', has)).toBe('BLG-99, UTF-8, blg-72, XBLG-72, BLG-720');
  });

  it('leaves code, links, paths, URLs and task: alone', () => {
    const md = ['`BLG-72` and `task:BLG-72`', '[see BLG-72](https://x.dev/BLG-72)', 'docs/BLG-72.md and BLG-72.ts', 'https://x.dev/issues/BLG-72', '```', 'BLG-72', '```', '@BLG-72 and #BLG-72'].join('\n');
    expect(linkTaskKeys(md, has)).toBe(md);
  });

  it('with mentions: "@BLG-72" (any case) is a chip too, but not in an address, code or a link (BLG-109)', () => {
    const o = { mentions: true };
    expect(linkTaskKeys('see @BLG-72 and @blg-73.', has, o)).toBe(`see ${link('BLG-72')} and ${link('BLG-73')}.`);
    expect(linkTaskKeys('@BLG-72, BLG-73', has, o)).toBe(`${link('BLG-72')}, ${link('BLG-73')}`);
    expect(linkTaskKeys('me@BLG-72.dev `@BLG-72` [@BLG-72](https://x.dev) @BLG-99', has, o)).toBe('me@BLG-72.dev `@BLG-72` [@BLG-72](https://x.dev) @BLG-99');
    // Without the option "@BLG-72" stays as the Mac's mentions read it.
    expect(linkTaskKeys('@BLG-72', has)).toBe('@BLG-72');
  });
});

/** The phone's words with chips in them (BLG-109): the same reading, cut into pieces. */
describe('splitTaskKeys', () => {
  const has = (k: string): boolean => k === 'BLG-98' || k === 'BLG-12';

  it('task: in inline code is the inline element’s, not a bare key (shared readInline)', () => {
    expect(splitTaskKeys('`task:BLG-98` and src/BLG-98.ts', has)).toEqual([{ text: '`task:BLG-98` and src/BLG-98.ts' }]);
    expect(readInline('task:BLG-98')).toEqual({ kind: 'task', key: 'BLG-98' });
  });

  it('stripCode keeps `task:KEY` in a sentence for the phone to draw, and folds keys inside code blocks away', () => {
    const prose = stripCode('Fixed `task:BLG-98` and BLG-12.\n\n```ts\nconst k = "BLG-12";\n```\n\n```beluga-tasks\nBLG-98\n```');
    expect(prose.text.split('\n')[0]).toBe('Fixed `task:BLG-98` and BLG-12.');
    expect(prose.code[0]).toEqual({ lang: 'ts', lines: 1 });
    expect(prose.code[1]).toEqual({ lang: 'beluga-tasks', lines: 1, block: { kind: 'tasks', text: 'BLG-98' } });
    // What the phone then links: the bare key, not the code's, not the inline element's.
    expect(linkTaskKeys(prose.text, has)).toContain(`and [BLG-12](${TASK_LINK_SCHEME}BLG-12).`);
    expect(linkTaskKeys(prose.text, has)).toContain('`task:BLG-98`');
  });
});

describe('a pasted task key becomes its mention (BLG-1256)', () => {
  const board = new Map([['RAT-2201', 'RAT-2201'], ['RAT-2202', 'RAT-2202']]);
  const find = (k: string): string | undefined => board.get(k.toUpperCase());

  it('turns a copied key, or a few, into "@KEY" mentions', () => {
    expect(taskKeysAsMentions('RAT-2201', find)).toBe('@RAT-2201');
    expect(taskKeysAsMentions('  rat-2201\n', find)).toBe('@RAT-2201');
    expect(taskKeysAsMentions('RAT-2201, RAT-2202', find)).toBe('@RAT-2201 @RAT-2202');
    expect(taskKeysAsMentions('@RAT-2202', find)).toBe('@RAT-2202');
  });

  it('leaves other pastes alone', () => {
    expect(taskKeysAsMentions('', find)).toBeUndefined();
    expect(taskKeysAsMentions('fix RAT-2201', find)).toBeUndefined();
    expect(taskKeysAsMentions('RAT-9999', find)).toBeUndefined();
    expect(taskKeysAsMentions('RAT-2201 RAT-9999', find)).toBeUndefined();
    expect(taskKeysAsMentions('UTF-8', find)).toBeUndefined();
  });
});
