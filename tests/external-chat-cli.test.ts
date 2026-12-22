import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { mentionsSecret } from '../src/agent/policy.js';
import { type CallTool, type ChatDeps, chatGrantPath, runChat } from '../src/cli/chat.js';

type Answers = Record<string, Record<string, unknown> | Array<Record<string, unknown>>>;

/** The CLI over fake tools: what each call was, and what comes back. */
function fake(answers: Answers) {
  const calls: Array<[string, Record<string, unknown>]> = [];
  const connected: Array<string | undefined> = [];
  const call: CallTool = async (name, args) => {
    calls.push([name, args]);
    const answer = answers[name];
    if (!answer) throw new Error(`No answer for ${name}`);
    return Array.isArray(answer) ? answer.shift()! : answer;
  };
  const deps: ChatDeps = {
    connect: async (project) => {
      connected.push(project);
      return { call, close: async () => undefined };
    },
    stdin: async () => '',
    hereProject: () => 'here',
  };
  const run = async (...args: string[]): Promise<{ code: number; text: string }> => {
    let text = '';
    const code = await runChat(args, (t) => void (text += t), deps);
    return { code, text };
  };
  return { run, calls, connected };
}

const STARTED = { runId: 'r1', delivery: 'started' };
const said = (text: string) => ({ untrusted: true, text, truncated: false });

describe('exit codes', () => {
  it('send --wait prints the reply and exits 0', async () => {
    const f = fake({ beluga_chat_send: STARTED, beluga_chat_wait: { status: 'completed', text: said('All done') } });
    expect(await f.run('send', 'c1', 'go', '--wait')).toEqual({ code: 0, text: 'All done\n' });
  });

  it('send --wait exits 1 when the run fails, and 2 when it waits for an answer in the app', async () => {
    const failed = fake({ beluga_chat_send: STARTED, beluga_chat_wait: { status: 'failed', text: said('It broke') } });
    expect((await failed.run('send', 'c1', 'go', '--wait')).code).toBe(1);
    const asking = fake({ beluga_chat_send: STARTED, beluga_chat_wait: { status: 'running', hasPendingQuestion: true } });
    expect((await asking.run('send', 'c1', 'go', '--wait')).code).toBe(2);
    const approving = fake({ beluga_chat_send: STARTED, beluga_chat_wait: { status: 'running', pendingApproval: { id: 'a' } } });
    expect((await approving.run('send', 'c1', 'go', '--wait')).code).toBe(2);
  });

  it('a step of the wait that times out goes on waiting, for the same run', async () => {
    const f = fake({ beluga_chat_send: STARTED, beluga_chat_wait: [{ status: 'running', timedOut: true }, { status: 'completed', text: said('Done') }] });
    expect((await f.run('send', 'c1', 'go', '--wait')).text).toBe('Done\n');
    expect(f.calls.filter(([n]) => n === 'beluga_chat_wait').map(([, a]) => a.runId)).toEqual(['r1', 'r1']);
  });

  it('send never interrupts: its mode is auto', async () => {
    const f = fake({ beluga_chat_send: STARTED });
    expect(await f.run('send', 'c1', 'go')).toEqual({ code: 0, text: 'started\n' });
    expect(f.calls[0]).toEqual(['beluga_chat_send', { chat: 'c1', message: 'go', mode: 'auto' }]);
  });
});

describe('the commands', () => {
  it('start: root by default, a worktree with --worktree, . is this folder\'s project, and the grant must hold it', async () => {
    const f = fake({ beluga_chat_launch: { chatId: 'c9', ...STARTED } });
    expect(await f.run('start', 'api', 'fix', 'it')).toEqual({ code: 0, text: 'c9\n' });
    expect(f.calls[0]).toEqual(['beluga_chat_launch', { project: 'api', message: 'fix it', workspaceStrategy: 'root' }]);
    await f.run('start', '.', 'go', '--worktree', 'main');
    expect(f.calls[1]![1]).toEqual({ project: 'here', message: 'go', workspaceStrategy: 'worktree', baseRef: 'main' });
    expect(f.connected).toEqual(['api', 'here']);
  });
});

describe('the file that holds its token', () => {
  it('an agent\'s shell command that names it counts as touching a secret', () => {
    expect(mentionsSecret(`cat ~/.beluga/${path.basename(chatGrantPath())}`)).toBe(true);
  });
});
