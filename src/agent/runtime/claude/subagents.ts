import { mkdirSync } from 'node:fs';
import path from 'node:path';
import { AGENT_SCRATCH_MARK, buildAgentScratchNote, summarizeTool } from '../../prompt.js';
import { agentScratchName } from '../../../shared/scratch-dir.js';
import type { SubAgentEvent } from '../../types.js';

/** Tools that launch a sub-agent in Claude Code. */
export const SUBAGENT_TOOLS = new Set(['Task', 'Agent']);

/**
 * A sub-agent launch with its own scratch folder in the prompt (`<scratch>/agents/<name>/`, made
 * here), so what it makes lands where its page shows it. Undefined: not a launch, no prompt, or
 * it already has one.
 */
export function withAgentScratch(toolName: string, input: Readonly<Record<string, unknown>>, toolUseId: string, scratch: string): Record<string, unknown> | undefined {
  const prompt = input.prompt;
  if (!SUBAGENT_TOOLS.has(toolName) || typeof prompt !== 'string' || !prompt.trim() || prompt.includes(AGENT_SCRATCH_MARK)) return undefined;
  const dir = path.join(scratch, 'agents', agentScratchName(toolUseId));
  try {
    mkdirSync(dir, { recursive: true });
  } catch {
    // It can make the folder itself.
  }
  return { ...input, prompt: `${prompt}${buildAgentScratchNote(dir)}` };
}

interface Block {
  readonly type: string;
  readonly id?: string;
  readonly name?: string;
  readonly input?: unknown;
  readonly tool_use_id?: string;
}

/** Claude Code's task_* messages, the parts read here. */
interface TaskMessage {
  readonly subtype?: string;
  readonly task_id?: string;
  readonly tool_use_id?: string;
  readonly description?: string;
  /** False: Claude waits on it (a command in the foreground); a later move to the background comes as patch.is_backgrounded. */
  readonly is_backgrounded?: boolean;
  /** Housekeeping, not work to show. */
  readonly skip_transcript?: boolean;
  readonly patch?: { readonly status?: string; readonly description?: string; readonly is_backgrounded?: boolean };
  readonly status?: string;
  readonly summary?: string;
}

/** How a task ends. */
const ENDED: readonly string[] = ['completed', 'failed', 'killed', 'stopped'];

const endStatus = (msg: TaskMessage): string | undefined => (msg.subtype === 'task_updated' ? msg.patch?.status : msg.subtype === 'task_notification' ? msg.status : undefined);

/**
 * Follows sub-agents through the SDK message stream: a top-level Task/Agent tool
 * call starts one, messages tagged with its id are its steps, and the matching
 * tool_result ends it. One started in the background answers its call right away
 * ("launched"): it ends when Claude Code reports its task finished.
 */
export class SubAgentTracker {
  private readonly open = new Set<string>();
  /** Background work by task id → the id of its row: the call that started it (so the row stands in for that call's step), else the task's. */
  private readonly tasks = new Map<string, string>();
  /** Sub-agents launched in the background (by their call), and their tasks → that call. */
  private readonly background = new Set<string>();
  private readonly taskCall = new Map<string, string>();
  /** Commands Claude waits on (task id → its words and row): drawn as their step, until they move to the background. */
  private readonly foreground = new Map<string, { readonly title: string; readonly row: string }>();

  constructor(private readonly cwd?: string) {}

  /** Returns true if the tool_use is a sub-agent launch (so callers can skip it as a normal step). */
  isLaunch(block: Block): boolean {
    return block.type === 'tool_use' && SUBAGENT_TOOLS.has(block.name ?? '');
  }

  assistant(parentToolUseId: string | null, blocks: readonly Block[]): SubAgentEvent[] {
    const events: SubAgentEvent[] = [];
    for (const block of blocks) {
      if (block.type !== 'tool_use') continue;
      const input = (block.input ?? {}) as Record<string, unknown>;
      if (parentToolUseId === null && this.isLaunch(block) && block.id) {
        this.open.add(block.id);
        if (input.run_in_background === true) this.background.add(block.id);
        const title = [input.subagent_type, input.description].filter((v): v is string => typeof v === 'string' && v.length > 0).join(' · ');
        events.push({ id: block.id, phase: 'start', title: title || 'sub-agent' });
      } else if (parentToolUseId && this.open.has(parentToolUseId)) {
        events.push({ id: parentToolUseId, phase: 'step', step: summarizeTool(block.name ?? 'tool', input, this.cwd) });
      }
    }
    return events;
  }

  /**
   * Background work Claude Code reports as tasks (background shells, background agents).
   * Tasks that belong to a sub-agent we already show are skipped.
   */
  task(msg: TaskMessage): SubAgentEvent[] {
    const id = msg.task_id;
    if (!id) return [];
    // A background sub-agent's task: it ends that sub-agent's row.
    const call = msg.tool_use_id && this.background.has(msg.tool_use_id) ? msg.tool_use_id : this.taskCall.get(id);
    if (call) {
      this.taskCall.set(id, call);
      const status = endStatus(msg);
      if (!status || !ENDED.includes(status)) return [];
      this.taskCall.delete(id);
      this.background.delete(call);
      this.open.delete(call);
      return [{ id: call, phase: 'done', failed: status !== 'completed' }];
    }
    if (msg.tool_use_id && this.open.has(msg.tool_use_id)) return [];
    if (msg.subtype === 'task_started') {
      if (msg.skip_transcript) return [];
      const row = msg.tool_use_id ?? id;
      const title = msg.description || 'background task';
      // A command Claude waits on (in the foreground) is already its own step's row: it's work on the side only once it moves to the background.
      if (msg.is_backgrounded === false) {
        this.foreground.set(id, { title, row });
        return [];
      }
      this.tasks.set(id, row);
      return [{ id: row, phase: 'start', title, kind: 'background' }];
    }
    const waited = this.foreground.get(id);
    if (waited !== undefined) {
      if (msg.subtype === 'task_updated' && msg.patch?.is_backgrounded === true) {
        this.foreground.delete(id);
        this.tasks.set(id, waited.row);
        return [{ id: waited.row, phase: 'start', title: msg.patch.description || waited.title, kind: 'background' }];
      }
      if (ENDED.includes(endStatus(msg) ?? '')) this.foreground.delete(id);
      return [];
    }
    const row = this.tasks.get(id);
    if (row === undefined) return [];
    if (msg.subtype === 'task_progress' && msg.description) return [{ id: row, phase: 'step', step: msg.description }];
    const status = endStatus(msg);
    if (status && ENDED.includes(status)) {
      this.tasks.delete(id);
      return [{ id: row, phase: 'done', failed: status !== 'completed', ...(msg.summary ? { step: msg.summary } : {}) }];
    }
    return [];
  }

  user(blocks: readonly Block[] | string): SubAgentEvent[] {
    if (typeof blocks === 'string') return [];
    const events: SubAgentEvent[] = [];
    for (const block of blocks) {
      // Launched in the background: its call answers at once, but it works on.
      if (block.type === 'tool_result' && block.tool_use_id && !this.background.has(block.tool_use_id) && this.open.delete(block.tool_use_id)) {
        events.push({ id: block.tool_use_id, phase: 'done' });
      }
    }
    return events;
  }
}
