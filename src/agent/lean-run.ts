import type { AgentRunInput } from './types.js';
import { buildChatLinkAppend } from './view-prompt.js';

/**
 * A run on a local endpoint, lean (BLG-1628). Measured on a factory (llama.cpp-style server, R9700):
 * a full run sent 116 tools and ~63K prompt tokens, about 33 s of prefill before the model wrote a
 * word. A local model reads every token of the prompt on its own hardware, so a run on an endpoint
 * gets the tools that make sense there, and the instructions for those only:
 *  - Claude Code's core tools (Bash, Read, Edit, Write, Agent, WebFetch, Skill, the to-do list…), not
 *    its agent-team, scheduling and worktree tools, nor WebSearch (Anthropic's server runs it).
 *  - Of Beluga's: the chat (send_chat, list_peers), reports, files, and the few a run needs to finish
 *    (work_in_project in a main folder's chat, end_dialogue in a dialogue, user_computer in a member's run on a factory).
 *  - A compact task board (board-tools.ts LEAN_BOARD): read, claim, note, settle criteria, prove, open a
 *    task, with short descriptions. Members pick up and work board tasks on a factory; same on your Mac.
 *  - By place (BLG-1644): on this Mac, your Mac's and your phone's tools stay (they're here); on a
 *    factory (a run given its endpoint whole, factory/local-run.ts) they go: it has no Mac, phone or screen.
 *  - Not: Claude in Chrome, your own MCP servers and connectors (Slack, Figma…; on a factory, user_computer
 *    finds and calls the member's one at a time, BLG-1703),
 *    sentinels and dashboards, the board's admin tools and long task brief, threads, other chats, call notes, shares, previews, views,
 *    and the briefs about them (graphs, views, orchestrating, the project's setup).
 * An endpoint set to Full tools (Settings › Agent › Local models) gets everything a run on Claude gets.
 */

/** Claude Code's built-in tools a lean run leaves out (as `disallowedTools` spells them). */
export const LEAN_LEFT_OUT_BUILTINS: readonly string[] = [
  'SendMessage',
  'ListAgents',
  'Workflow',
  'ScheduleWakeup',
  'CronCreate',
  'CronDelete',
  'CronList',
  'EnterWorktree',
  'ExitWorktree',
  'ReportFindings',
  'NotebookEdit',
  'TaskStop',
  'WebSearch',
  'RemoteTrigger',
  'PushNotification',
  'Monitor',
];

/** Of Beluga's room tools (server `beluga`), the ones a lean run keeps. */
export const LEAN_ROOM_TOOLS: ReadonlySet<string> = new Set(['send_chat', 'list_peers', 'write_report', 'send_file', 'work_in_project', 'end_dialogue', 'user_computer']);

/** Where a lean run runs: this Mac, or a factory (its local runner given whole: factory/local-run.ts). */
export type LeanPlace = 'mac' | 'factory';

export const leanPlaceOf = (input: Pick<AgentRunInput, 'localTarget'>): LeanPlace => (input.localTarget ? 'factory' : 'mac');

/** The same run, lean: the tool groups and their briefs that don't belong on a local endpoint (or in its place) left out. */
export function leanRun(input: AgentRunInput, place: LeanPlace = leanPlaceOf(input)): AgentRunInput {
  const { phoneTools, phoneBrief, macTools, macBrief, ...rest } = leanAnywhere(input);
  const here = place === 'mac' ? { ...(phoneTools ? { phoneTools } : {}), ...(phoneBrief ? { phoneBrief } : {}), ...(macTools ? { macTools } : {}), ...(macBrief ? { macBrief } : {}) } : {};
  return { ...rest, ...here };
}

/**
 * The same run, with what differs from one chat to the next moved out of the start of its prompt
 * (BLG-1731). A server reuses a prompt only up to the first byte that differs, and many models'
 * templates put the tools after the system prompt. Measured on a Lucebox: a new chat reused 777 of
 * 14,340 tokens and waited 30 to 46 s. This chat's address goes with a conversation's first message;
 * Claude Code moves its own part (its folder, its memory's path, git status) when `stablePrompt` says so.
 */
export function stableStart(input: AgentRunInput): AgentRunInput {
  const { chatLink, ...rest } = input;
  const opening = chatLink && !input.place?.resume ? buildChatLinkAppend(chatLink).trim() : '';
  return { ...rest, stablePrompt: true, ...(opening ? { opening } : {}) };
}

function leanAnywhere(input: AgentRunInput): AgentRunInput {
  const {
    sentinelTools: _sentinel,
    sentinelBrief: _sentinelBrief,
    sentinelRun: _sentinelRun,
    dashboardTools: _dashboard,
    callNotesTools: _calls,
    mcpTools: _mcp,
    previewTools: _preview,
    previewBrief: _previewBrief,
    shareTools: _shares,
    pluginTools: _plugins,
    threadTools: _threads,
    chatTools: _chats,
    askChats: _askChats,
    taskBrief: _taskBrief,
    planTask: _planTask,
    setup: _setup,
    orchestrateBrief: _orchestrate,
    chrome: _chrome,
    ...rest
  } = input;
  // ownerMcp stays (it also says the run is yours: your env, settings and skills); with `lean`, your MCP servers aren't mounted (runner.ts).
  return { ...rest, lean: true, leaveOutTools: [...new Set([...(input.leaveOutTools ?? []), ...LEAN_LEFT_OUT_BUILTINS])] };
}
