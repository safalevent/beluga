import type { AppState } from '@beluga/core/store.js';
import { familyHolds } from '@beluga/core/threads/family.js';
import { activityOf, ownerChatOf } from '@beluga/ui/workspace-models.js';
import { worktreeOrigin } from '@beluga/workspaces/origin.js';
import { type ReadyReason, readyWhy } from '@beluga/workspaces/put-away.js';
import { formatBytes } from '@beluga/shared/format.js';
import type { Project, Workspace } from '@beluga/workspaces/types.js';
import { tokensOf } from '@beluga/workspaces/usage-days.js';

/** What the breakdown is ordered by. */
export type SortKey = 'size' | 'tokens' | 'recent';

/** Projects take a colour slot in sidebar order (1–8); the rest share "other". Chats stay neutral. */
export const COLOR_SLOTS = 8;
export type ColorSlot = number | 'other' | 'chats';

export interface WsRow {
  readonly ws: Workspace;
  readonly project: Project;
  /** Bytes on disk; undefined until measured. */
  readonly disk: number | undefined;
  readonly tokens: number;
  readonly cost: number;
  readonly runs: number;
  readonly lastActive: number;
  /** A worktree of yours (its folder can be archived to free space). */
  readonly archivable: boolean;
}

/** Folders Claude Code's sub-agents left behind in a project, counted as one line. */
export interface AgentLeftovers {
  readonly count: number;
  readonly disk: number;
  /** How many have no uncommitted work (only those are cleaned up), and their bytes. */
  readonly clean: number;
  readonly cleanDisk: number;
}

export interface ProjectRow {
  readonly project: Project;
  readonly slot: ColorSlot;
  /** Worktree bytes (the main folder is the project itself, so it isn't counted). */
  readonly disk: number;
  readonly tokens: number;
  readonly cost: number;
  readonly lastActive: number;
  readonly rows: readonly WsRow[];
  readonly agents?: AgentLeftovers;
}

export type CleanupReason = ReadyReason | 'agents';

/** Something safe to put away for its space: a worktree, or a project's sub-agent leftovers. */
export interface Cleanup {
  readonly key: string;
  readonly reason: CleanupReason;
  readonly project: Project;
  readonly slot: ColorSlot;
  readonly disk: number;
  readonly ws?: Workspace;
  readonly agents?: AgentLeftovers;
}

const DAY = 86_400_000;
/** When something last happened in a workspace (Claude, a message, or its creation). */
export function lastActiveOf(state: AppState, ws: Workspace): number {
  return Math.max(activityOf(state.log, `ws:${ws.id}`).lastTs ?? 0, ws.usage?.lastAt ?? 0, ws.createdAt ?? 0);
}

const shown = (w: Workspace): boolean => !w.archived && worktreeOrigin(w) !== 'agent';
const isAgent = (w: Workspace): boolean => !w.archived && worktreeOrigin(w) === 'agent';
/** Folders that are space you could get back: worktrees and stand-alone chat folders. */
const counted = (w: Workspace): boolean => w.kind === 'worktree' || (w.kind === 'chat' && !w.projectRoot);

export function slotOf(projects: readonly Project[], p: Project): ColorSlot {
  if (!p.root) return 'chats';
  const i = projects.filter((x) => x.root).indexOf(p);
  return i >= 0 && i < COLOR_SLOTS ? i + 1 : 'other';
}

function wsRow(state: AppState, project: Project, ws: Workspace): WsRow {
  return {
    ws,
    project,
    disk: state.disk[ws.id],
    tokens: tokensOf(ws.usage),
    cost: ws.usage?.cost ?? 0,
    runs: ws.usage?.runs ?? 0,
    lastActive: lastActiveOf(state, ws),
    archivable: ws.kind === 'worktree' && !ws.external,
  };
}

function agentsOf(state: AppState, p: Project): AgentLeftovers | undefined {
  const list = p.workspaces.filter(isAgent);
  if (!list.length) return undefined;
  const clean = list.filter((w) => w.status?.changed === 0);
  const bytes = (ws: readonly Workspace[]): number => ws.reduce((n, w) => n + (state.disk[w.id] ?? 0), 0);
  return { count: list.length, disk: bytes(list), clean: clean.length, cleanDisk: bytes(clean) };
}

const byKey: Record<SortKey, (a: { disk?: number; tokens: number; lastActive: number }, b: { disk?: number; tokens: number; lastActive: number }) => number> = {
  size: (a, b) => (b.disk ?? 0) - (a.disk ?? 0) || b.tokens - a.tokens,
  tokens: (a, b) => b.tokens - a.tokens || (b.disk ?? 0) - (a.disk ?? 0),
  recent: (a, b) => b.lastActive - a.lastActive,
};

/** Every project with its workspaces, totals and colour, ordered by `sort` (the main folder stays first). */
export function projectRows(state: AppState, sort: SortKey): ProjectRow[] {
  const rows = state.projects.map((p): ProjectRow => {
    const list = p.workspaces.filter(shown).map((w) => wsRow(state, p, w));
    const agents = agentsOf(state, p);
    const main = list.filter((r) => r.ws.kind === 'main');
    const rest = list.filter((r) => r.ws.kind !== 'main').sort(byKey[sort]);
    return {
      project: p,
      slot: slotOf(state.projects, p),
      disk: list.filter((r) => counted(r.ws)).reduce((n, r) => n + (r.disk ?? 0), 0) + (agents?.disk ?? 0),
      // Tokens and cost count archived workspaces too: they were spent.
      tokens: p.workspaces.reduce((n, w) => n + tokensOf(w.usage), 0),
      cost: p.workspaces.reduce((n, w) => n + (w.usage?.cost ?? 0), 0),
      lastActive: Math.max(0, ...list.map((r) => r.lastActive)),
      rows: [...main, ...rest],
      ...(agents ? { agents } : {}),
    };
  });
  return rows.filter((r) => r.rows.length || r.agents).sort(byKey[sort]);
}

/**
 * Worktrees you can put away without losing anything (workspaces/put-away.ts), and sub-agent
 * leftovers. Biggest first.
 */
export function cleanups(state: AppState, rows: readonly ProjectRow[], now: number): Cleanup[] {
  const out: Cleanup[] = [];
  for (const pr of rows) {
    for (const r of pr.rows) {
      // A thread of it at work, or one that needs you: its archive would stop it.
      if (!r.archivable) continue;
      const pull = state.prs[r.ws.id]?.state;
      const chat = ownerChatOf(state.projects, r.ws);
      const busy = [r.ws, ...(chat ? [chat] : [])].some((w) => familyHolds(state, w.id) || activityOf(state.log, `ws:${w.id}`).running);
      const lastAt = Math.max(r.lastActive, chat ? lastActiveOf(state, chat) : 0);
      const reason = readyWhy({ lastAt, busy, prOpen: pull === 'OPEN', merged: pull === 'MERGED', keepAsked: Boolean(r.ws.kept || r.ws.stay), status: r.ws.status }, now);
      if (reason) out.push({ key: r.ws.id, reason, project: pr.project, slot: pr.slot, disk: r.disk ?? 0, ws: r.ws });
    }
    if (pr.agents?.clean) out.push({ key: `agents:${pr.project.id}`, reason: 'agents', project: pr.project, slot: pr.slot, disk: pr.agents.cleanDisk, agents: pr.agents });
  }
  return out.sort((a, b) => b.disk - a.disk);
}

/** What a cleanup did. */
export interface Cleaned {
  readonly archived: number;
  readonly removed: number;
  /** Sub-agent worktrees that stayed (uncommitted work, or their folder couldn't go). */
  readonly kept: number;
  readonly bytes: number;
}

const s = (n: number): string => (n === 1 ? '' : 's');

/** A cleanup's result in words, a sentence per thing; undefined when it did nothing (an error says why then). */
export function cleanedText(c: Cleaned): { readonly title: string; readonly detail: readonly string[] } | undefined {
  if (!c.archived && !c.removed && !c.kept) return undefined;
  const detail = [
    ...(c.archived ? [`Archived ${c.archived} worktree${s(c.archived)}.`] : []),
    ...(c.removed ? [`Removed ${c.removed} sub-agent worktree${s(c.removed)}.`] : []),
    ...(c.kept ? [`Kept ${c.kept} sub-agent worktree${s(c.kept)}.`] : []),
  ];
  const title = !c.archived && !c.removed ? 'Nothing was removed' : c.bytes ? `Freed about ${formatBytes(c.bytes)}` : 'Cleaned up';
  return { title, detail };
}

// ---------------------------------------------------------------- formatting

/** "$0.25", "$14", "<$0.01". */
export function formatCost(usd: number): string {
  if (usd <= 0) return '$0';
  if (usd < 0.01) return '<$0.01';
  return usd >= 100 ? `$${Math.round(usd)}` : `$${usd.toFixed(2)}`;
}

/** One decimal under 10 ("2.4B", "2B"), none from 10 up ("12B"). */
const scaled = (n: number, unit: number, suffix: string): string => `${(n / unit).toFixed(n >= 9.95 * unit ? 0 : 1).replace(/\.0$/, '')}${suffix}`;

/** "35k tokens"-style compact counts: 950, 35k, 1.2M, 2.4B, 1.1T. */
export function compact(n: number): string {
  if (n >= 999_500_000_000) return scaled(n, 1_000_000_000_000, 'T');
  if (n >= 999_500_000) return scaled(n, 1_000_000_000, 'B');
  if (n >= 1_000_000) return `${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1)}M`;
  if (n >= 10_000) return `${Math.round(n / 1000)}k`;
  if (n >= 1000) return `${(n / 1000).toFixed(1)}k`;
  return String(Math.round(n));
}

/** "just now", "12 min ago", "3 h ago", "yesterday", "5 d ago", "3 wk ago". */
export function ago(ts: number, now: number): string {
  const m = Math.round((now - ts) / 60_000);
  if (m < 1) return 'just now';
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 24) return `${h} h ago`;
  const d = Math.round(h / 24);
  if (d === 1) return 'yesterday';
  return d < 14 ? `${d} d ago` : `${Math.round(d / 7)} wk ago`;
}

/** When a plan window resets: "3:10 PM" today, else "Thu 9 AM". */
export function resetsAt(ts: number, now: number): string {
  const d = new Date(ts);
  const time = d.toLocaleTimeString([], { hour: 'numeric', minute: d.getMinutes() ? '2-digit' : undefined });
  return ts - now < DAY && d.getDate() === new Date(now).getDate() ? time : `${d.toLocaleDateString([], { weekday: 'short' })} ${time}`;
}

export const REASON: Record<CleanupReason, string> = {
  merged: 'Merged',
  nothing_new: 'Nothing new on its branch',
  idle: 'Idle two weeks',
  agents: 'Left by sub-agents',
};
