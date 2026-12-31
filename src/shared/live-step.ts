import { toolFamily } from './steps.js';

/**
 * What an agent answering in a chat is doing now, in a few words for everyone in the chat
 * ("Running a command", "Taking a screenshot"). It's made from the tool's name only: the paths,
 * commands and contents of a step stay on the Mac that runs it. Browser-safe.
 */

/** The longest step line a `live` frame carries. */
export const LIVE_STEP_MAX = 60;

/** Tools named by their own words, before their family is looked at. */
const BY_NAME: ReadonlyArray<readonly [RegExp, string]> = [
  [/screenshot|screen_?shot|capture/i, 'Taking a screenshot'],
  [/^mcp__claude-in-chrome__|^mcp__.*browser/i, 'Using the browser'],
  [/^(mcp__beluga_phone__|phone_)/, 'Using the phone'],
  [/^(ask_agent|ask_person|run_on|run_on_peer|wait_for|check)$/, 'Asking a friend’s agent'],
  [/^(mcp__beluga_plugins__|plugin_)/, 'Working on a plugin'],
  [/^(send_chat|message_person|send_to_chat|wait_for_chat)$/, 'Sending a message'],
  [/^(send_file|get_file|get_peer_file|read_peer_file|list_peer_files)$/, 'Moving files'],
  [/^(write_report)$/, 'Writing a report'],
  [/^(task_|board_|plan_)/, 'Updating the board'],
  [/^(Skill)$/, 'Using a skill'],
  [/^(ToolSearch)$/, 'Getting its tools ready'],
  [/^WebSearch$/, 'Searching the web'],
  [/^WebFetch$/, 'Reading a web page'],
];

const BY_FAMILY: Readonly<Record<ReturnType<typeof toolFamily>, string>> = {
  bash: 'Running a command',
  read: 'Reading files',
  edit: 'Editing files',
  search: 'Looking through files',
  web: 'Searching the web',
  agent: 'Working with helpers',
  message: 'Working with helpers',
  todo: 'Planning',
  mcp: 'Using a tool',
  other: 'Working',
};

/** A step line as the agent reports it ("Bash npm test", "Read src/app.ts") → its tool's name. */
export const toolNameOf = (stepLine: string): string => stepLine.trim().split(/\s+/, 1)[0] ?? '';

/** The step in a few words, from its tool's name alone. */
export function liveStep(stepLine: string): string {
  const name = toolNameOf(stepLine);
  if (!name) return 'Working';
  const short = name.replace(/^mcp__beluga__/, '');
  const hit = BY_NAME.find(([re]) => re.test(short));
  return hit ? hit[1] : BY_FAMILY[toolFamily(short)];
}

/** "Running a command · step 4", or only one of them, or nothing. */
export function liveStepLine(step: string | undefined, steps: number | undefined): string {
  const words = step?.trim();
  const count = steps && steps > 0 ? `step ${steps}` : '';
  return [words, count].filter(Boolean).join(' · ');
}
