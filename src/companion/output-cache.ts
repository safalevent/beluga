import path from 'node:path';
import { assistantOf } from '../core/assistant/registry.js';
import { claudeCodeOf } from '../core/claude-code/launch.js';
import { tempOutputs } from '../core/claude-code/temp-outputs.js';
import type { Session } from '../core/session.js';
import type { DomainState, Store } from '../core/store.js';
import { ASSISTANT_CHANNEL, isAssistant } from '../shared/assistant.js';
import { isSentPath } from '../shared/scratch-dir.js';
import { scratchListing } from '../workspaces/scratch-listing.js';
import { chatWorktreesOf } from '../ui/workspace-models.js';
import type { ConvOutput } from './views.js';

/**
 * Outputs for the phone's views come from disk, so they're gathered here in the background (the
 * scratch folders of a conversation, and what its sub-agents made, as the computer's Outputs tab
 * shows them) for the conversations a phone has open plus the latest few, every few seconds while a
 * phone is linked; views read the cache, never the disk.
 */

type Projects = DomainState['projects'];
type Ws = Projects[number]['workspaces'][number];

/** Where a conversation's outputs are: the worktrees a chat works in (work_in_project), then its own folder. */
export function outputFolders(projects: Projects, ws: Ws): Ws[] {
  return [...(ws.kind === 'chat' ? chatWorktreesOf(projects, ws) : []), ws].filter((w) => w.path && !w.pending);
}

const REFRESH_MS = 5_000;
/** Besides the ones on a phone's screen: the latest conversations, for Home's outputs strip. */
const RECENT = 8;
/** Outputs kept per conversation, the newest. */
const MAX_OUTPUTS = 100;

export class OutputCache {
  private readonly cache = new Map<string, readonly ConvOutput[]>();
  private watched: readonly string[] = [];
  private timer?: NodeJS.Timeout;
  private busy = false;

  constructor(
    private readonly session: Session,
    private readonly store: Store,
    private readonly changed: () => void,
  ) {}

  // Your Mac's chats share its folder, so its outputs (BLG-102).
  get = (channel: string): readonly ConvOutput[] => this.cache.get(isAssistant(channel) ? ASSISTANT_CHANNEL : channel) ?? [];

  watch(channels: readonly string[], linked: boolean): void {
    this.watched = channels;
    if (linked && !this.timer) {
      this.timer = setInterval(() => void this.refresh(), REFRESH_MS);
      this.timer.unref();
      void this.refresh();
    } else if (!linked && this.timer) {
      clearInterval(this.timer);
      this.timer = undefined;
    } else if (linked) void this.refresh();
  }

  stop(): void {
    clearInterval(this.timer);
  }

  private channels(): string[] {
    const state = this.store.getState();
    const last = new Map<string, number>();
    for (const l of state.log) if (l.channel.startsWith('ws:')) last.set(l.channel, Math.max(last.get(l.channel) ?? 0, l.ts));
    const recent = [...last.entries()].sort((a, b) => b[1] - a[1]).slice(0, RECENT).map(([c]) => c);
    // Your Mac always: Home's "Ask your Mac" counts what it sent you.
    return [...new Set([ASSISTANT_CHANNEL, ...this.watched, ...recent])];
  }

  private async refresh(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      const state = this.store.getState();
      let moved = false;
      for (const channel of this.channels()) {
        if (channel === ASSISTANT_CHANNEL) {
          // Its scratch folder: the screenshots and files it sent you (core/assistant).
          const mine = (await assistantOf(this.session)?.outputs().catch(() => [])) ?? [];
          const all = mine.slice(0, MAX_OUTPUTS);
          if (JSON.stringify(this.cache.get(channel)) !== JSON.stringify(all)) moved = true;
          this.cache.set(channel, all);
          continue;
        }
        const wsId = channel.slice(3);
        const ws = state.projects.flatMap((p) => p.workspaces).find((w) => w.id === wsId);
        if (!ws?.path) continue;
        const found: ConvOutput[] = [];
        for (const folder of outputFolders(state.projects, ws)) found.push(...(await this.inFolder(folder, ws)));
        // One conversation's file in the temp folder is found from each folder it worked in: listed once.
        const once = new Map(found.map((o) => [o.path, o]));
        const all = [...once.values()].sort((a, b) => (b.ts ?? 0) - (a.ts ?? 0)).slice(0, MAX_OUTPUTS);
        const before = this.cache.get(channel);
        if (JSON.stringify(before) !== JSON.stringify(all)) moved = true;
        this.cache.set(channel, all);
      }
      if (moved) this.changed();
    } finally {
      this.busy = false;
    }
  }

  /** One folder's: its scratch files, its sub-agents', and what the conversation's agent (`chat`) saved in the temp folder. */
  private async inFolder(ws: Ws, chat: Ws): Promise<ConvOutput[]> {
    // What you sent Claude (sent/) is yours, not one of its outputs.
    const scratch = (await scratchListing(ws.path).catch(() => [])).filter((f) => !isSentPath(f.path)).map((f) => ({ path: path.join(ws.path, f.path), size: f.size, ts: f.mtime, cwd: ws.path }));
    const agents = this.agentOutputs(ws.id, ws.path);
    // What its agent saved in the temp folder, as the Scratch tab shows it (a sub-agent's is in `agents` already).
    const named = new Set(agents.map((a) => a.path.replace(/^\/private(?=\/)/, '')));
    const temp = (await tempOutputs(ws.path, chat.sessionId)).filter((f) => !named.has(f.path.replace(/^\/private(?=\/)/, ''))).map((f) => ({ path: f.path, size: f.size, ts: f.mtime, cwd: ws.path }));
    return [...agents, ...scratch, ...temp];
  }

  /** What the sub-agents of this workspace's own Claude Code sessions made (claudeCode.outputs). */
  private agentOutputs(wsId: string, cwd: string): ConvOutput[] {
    let watcher: ReturnType<typeof claudeCodeOf>;
    try {
      watcher = claudeCodeOf(this.session);
    } catch {
      return [];
    }
    return this.store
      .getState()
      .claudeCode.sessions.filter((s) => s.workspaceId === wsId)
      .flatMap((s) =>
        s.agents.flatMap((a) =>
          watcher.outputs(s.id, a.id).outputs.map((o) => ({ path: o.path, size: o.size, ts: o.mtime, by: a.toolUseId ?? a.id, cwd })),
        ),
      );
  }
}
