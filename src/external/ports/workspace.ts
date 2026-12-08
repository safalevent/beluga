import type { MacTools, PhoneTools } from '../../agent/types.js';
import type { AgentId } from './chat-control.js';
import type { PlasticPort } from './plastic.js';

/**
 * The worktree life cycle, and looking at this Mac and the phone. A task or plan started here runs
 * nothing as you: a task's first message goes through the chat port, and an agent writes its own plan.
 */

export interface WorktreeRef {
  readonly id: string;
  readonly projectId: string;
  readonly name: string;
  readonly archived: boolean;
  /** A chat archives and restores as a worktree does, but has no branch to merge. */
  readonly kind: 'worktree' | 'chat';
}

export type MergeOutcome = { readonly merged: true; readonly mainFolder?: { readonly kind: string; readonly message: string } } | { readonly merged: false; readonly reason: string; readonly files: readonly string[] };

export interface WorkspacePort {
  /** A worktree or a chat, archived or not. Never a main folder. */
  worktree(ref: string): WorktreeRef | undefined;
  /** A task an agent can see, by its key. */
  /** runtime: the agent the task names to work it, when it names one. */
  task(key: string): { readonly key: string; readonly projectId: string; readonly runtime?: string } | undefined;
  /**
   * Makes the task's worktree, marked as this agent's. `checkinPaths`: main-folder paths of a Plastic
   * project checked in first (only those), so the task's branch starts from them. → its chat, what its
   * first message says, and what was checked in.
   */
  startTask(key: string, by: AgentId, checkinPaths?: readonly string[], pending?: boolean): Promise<{ readonly chatId: string; readonly message: string; readonly checkedIn?: { readonly paths: readonly string[]; readonly changeset?: number } }>;
  /** A plan with no run: the agent writes its draft. */
  startPlan(projectId: string, goal: string, by: AgentId): Promise<{ readonly id: string }>;
  archive(id: string): Promise<boolean>;
  restore(id: string): Promise<boolean>;
  merge(id: string): Promise<MergeOutcome | undefined>;
  /** A Plastic project's own steps (its tasks are Plastic workspaces, no git). */
  readonly plastic: PlasticPort;
  mac(): MacTools;
  /** Undefined: no phone is set up. */
  phone(): PhoneTools | undefined;
  /** You turned the phone off for agents. */
  phoneOff(): boolean;
  /** The phone's own setting for agents and your runs. */
  phoneUse(): 'off' | 'ask' | 'use' | 'full';
}
