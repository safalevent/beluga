import { describe, expect, it } from 'vitest';
import { ASK_TOOLS, askBrief, readChatsOnly, vetAsk } from '../src/agent/ask-run.js';
import { runToolSuites } from '../src/agent/run-tools.js';
import { runInstructions } from '../src/agent/run-instructions.js';
import { toolName } from '../src/agent/tool-kit.js';
import type { AgentRunInput, ChatTools } from '../src/agent/types.js';
import { safetyFor } from '../src/agent/runtime/types.js';

/**
 * BLG-63: an Ask chat's run only reads chats. It has search_chats, read_chat and list_chats, and no
 * tool that edits, runs a command or sends. Its other tools and briefs are dropped from its input.
 */

const chatTools: ChatTools = { list: () => '', read: () => '', search: () => '', send: async () => '', wait: async () => '', settle: () => '', chain: () => ({}) as never };
const nothing = () => undefined;

function fullInput(): AgentRunInput {
  return {
    prompt: 'how did we fix the flaky tests?',
    requesterName: 'you',
    viaAgent: false,
    context: [],
    scope: 'full',
    signal: new AbortController().signal,
    onEvent: nothing,
    onFileTouched: nothing,
    canUseTool: async () => true,
    place: { cwd: '/tmp/mac', additionalDirectories: [], autoEdit: true, onSession: nothing },
    channel: 'mac:assistant:ab12',
    chatTools,
    macTools: {} as never,
    macBrief: 'You are Your Mac',
    board: {} as never,
    taskBrief: 'a task',
    sentinelTools: {} as never,
    sentinelBrief: 'a sentinel',
    phoneTools: {} as never,
    phoneBrief: 'a phone',
    callNotesTools: {} as never,
    mcpTools: {} as never,
    threadTools: {} as never,
    planTools: {} as never,
    scratchDir: '.beluga/scratch',
    ownerMcp: true,
    chrome: {} as never,
    env: { SECRET: 'x' },
    launchArgs: { claude: ['--dangerously-skip-permissions'] },
    continueInWorktree: async () => '',
    vetTool: nothing,
    writingBrief: 'plain words',
  };
}

describe('readChatsOnly', () => {
  it('keeps only the chat tools: search_chats, read_chat and list_chats', () => {
    const input = readChatsOnly(fullInput());
    const suites = runToolSuites(input, {} as never, {} as never, '/tmp/mac');
    expect(Object.keys(suites)).toEqual(['beluga_chats']);
    const names = suites.beluga_chats!.tools.map((t) => toolName('beluga_chats', t.name)).sort();
    expect(names).toEqual([...ASK_TOOLS].sort());
    expect(names).not.toContain('mcp__beluga_chats__send_to_chat');
    expect(names).not.toContain('mcp__beluga_chats__wait_for_chat');
    expect(suites.beluga_chats!.alwaysLoad).toBe(true);
  });

  it('drops every other tool, brief, secret and launch flag of the run', () => {
    const input = readChatsOnly(fullInput()) as unknown as Record<string, unknown>;
    for (const key of ['macTools', 'board', 'taskBrief', 'sentinelTools', 'sentinelBrief', 'phoneTools', 'phoneBrief', 'callNotesTools', 'mcpTools', 'threadTools', 'planTools', 'scratchDir', 'ownerMcp', 'chrome', 'env', 'launchArgs', 'continueInWorktree'])
      expect(input[key], key).toBeUndefined();
    expect(input.writingBrief).toBe('plain words');
    expect(input.macBrief).toBe(askBrief());
    expect((input.place as { autoEdit: boolean }).autoEdit).toBe(false);
  });

  it('runs only on an agent that Beluga gates at each step: others could run a command a chat put in its mind', () => {
    const asked = readChatsOnly(fullInput());
    expect(safetyFor({ canGateEveryTool: true, hasSandbox: false } as never, asked)).toEqual({ kind: 'gated' });
    for (const hasSandbox of [true, false]) expect(safetyFor({ canGateEveryTool: false, hasSandbox } as never, asked)).toMatchObject({ kind: 'sandbox', refuse: expect.stringMatching(/Ask/) });
  });

  it('its gate lets the chat reads through and refuses edits, commands, sends and other tools', () => {
    const vet = readChatsOnly(fullInput()).vetTool!;
    for (const t of ASK_TOOLS) expect(vet(t, {})).toBeUndefined();
    for (const t of ['Bash', 'Edit', 'Write', 'Read', 'WebFetch', 'mcp__beluga_chats__send_to_chat', 'mcp__beluga__send_chat', 'mcp__beluga_mac__start_worktree', 'mcp__github__create_issue']) expect(vet(t, {}), t).toMatch(/only reads chats/);
    expect(vetAsk('ToolSearch')).toBeUndefined();
  });

  it('the brief says how to search, read, cite with chips and say when nothing was found', () => {
    const text = runInstructions(readChatsOnly(fullInput()), 'kay');
    expect(text).toContain('search_chats');
    expect(text).toContain('read_chat');
    expect(text).toContain('`chat:');
    expect(text).toMatch(/nothing/i);
    expect(text).not.toContain('send_to_chat');
  });
});
