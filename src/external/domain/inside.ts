import type { Level } from './decide.js';
import { CHAT_TOOLS, DISCOVERY_TOOLS, PEER_TOOLS, STATE_TOOLS, TOOL_ACCESS, type ExternalTool } from './tools.js';

/**
 * An agent of yours that lives inside Beluga (a sentinel) looks at Beluga and changes things in it
 * with the tools an agent from outside gets: the same classes, cards and log. What it has tools of
 * its own for is left out here (chats, tasks, sentinels, dashboards, plans, people), with their own
 * rules, and so is all that starts another agent.
 */

export interface InsideAgent {
  readonly id: string;
  readonly name: string;
  /** `looks`: it reads, and changes nothing. Else each change is judged as at that level. */
  readonly may: 'looks' | Extract<Level, 'trusted' | 'full'>;
}

const ITS_OWN = new Set<string>([...CHAT_TOOLS, ...STATE_TOOLS, ...PEER_TOOLS, ...DISCOVERY_TOOLS]);

/** By name, not only by list: a new tool of these is its own business too (a sentinel must not turn itself on, or say yes to its own merge, by another door). */
const ITS_OWN_KIND = /^(sentinels?|dashboards?|metrics?|tasks?|boards?|plans?|threads?|external|approvals?|chat|phone|terminals?)_/;
/** What its commands do under their own rules (a file written, a program started), and what starts an agent. */
const BY_HAND = new Set<string>(['file_save', 'net_file_save_to', 'start_plan', 'start_worktree', 'start_task', 'ci_investigate_deploy']);

export const insideTool = (name: ExternalTool): boolean => !ITS_OWN.has(name) && !ITS_OWN_KIND.test(name) && !BY_HAND.has(name) && TOOL_ACCESS[name] !== 'launch_or_send' && TOOL_ACCESS[name] !== 'reach_people';
export const looksOnly = (name: ExternalTool): boolean => TOOL_ACCESS[name] === 'read';
