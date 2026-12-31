import type { AgentRef } from '../protocol.js';
import type { RuntimeChoice, RuntimeModel } from './agent-runtimes.js';
import { localModelOf, modelName } from './agent-label.js';
import type { Effort } from './settings-schema.js';
import { type RunsFor, type SubscribedState, modelRunIn, subscribedModels } from './subscriptions.js';

/**
 * The agent picker (BLG-446), as the Mac's composer and the phone show it: runtimes as groups
 * (Claude › Opus, Sonnet…; Codex › …; Local model › …), each with its models and the effort levels
 * they take. Your default agent's group comes first and open; the others sit behind it. A runtime
 * this Mac doesn't run stays, greyed, saying what's missing. Browser-safe.
 */

/** The parts of the app's state the picker reads. */
export interface PickerState extends SubscribedState {
  readonly runtimes: readonly RuntimeChoice[];
  /** Claude Code's own models (the 'claude' runtime's). */
  readonly models: readonly RuntimeModel[];
  readonly prefs: SubscribedState['prefs'] & { readonly model?: string; readonly defaultAgent?: AgentRef; readonly projectAgents?: Readonly<Record<string, AgentRef>> };
  readonly projects: ReadonlyArray<{ readonly id?: string; readonly name?: string; readonly workspaces: ReadonlyArray<{ readonly id: string; readonly agent?: AgentRef; readonly model?: string; readonly subscription?: string; readonly projectId?: string }> }>;
  /** The Sentinel chats, each with its own pick (a sentinel's own chat is one of them). */
  readonly sentinel?: { readonly chats?: { readonly chats: readonly ChatPicked[] } };
}

/** A chat that is no workspace, and what is picked in its message box. */
interface ChatPicked {
  readonly channel: string;
  readonly agent?: AgentRef;
  readonly model?: string;
  readonly effort?: Effort | null;
}

export interface PickerModel extends RuntimeModel {
  readonly on: boolean;
}

export interface PickerGroup {
  readonly runtime: string;
  readonly label: string;
  readonly available: boolean;
  readonly why?: string;
  /** Your default agent's runtime. */
  readonly isDefault: boolean;
  /** The runtime this conversation runs on now. */
  readonly current: boolean;
  readonly models: readonly PickerModel[];
}

export interface AgentPicker {
  /** The conversation it picks for (undefined: new conversations). */
  readonly conversation?: string;
  readonly runtime: string;
  /** The picked model's value ('' = the runtime's default, also when the subscription it runs on hasn't the picked one). */
  readonly model: string;
  /** The chip: "Opus", or "Codex · GPT-5" for a runtime other than your default. */
  readonly label: string;
  /** Default first, then the rest in Beluga's order. */
  readonly groups: readonly PickerGroup[];
}

/** What picking an entry does: a model of the same runtime is a model change, another runtime an agent change. */
export type PickAction = { readonly kind: 'model'; readonly value: string } | { readonly kind: 'agent'; readonly agent: AgentRef };

const DEFAULT_RUNTIME = 'claude';

/** The conversation's own pick: its workspace's, or the Sentinel chat's. */
const workspaceOf = (state: PickerState, channel: string): { readonly agent?: AgentRef; readonly model?: string } | undefined => {
  const id = channel.startsWith('ws:') ? channel.slice(3) : undefined;
  return id ? state.projects.flatMap((p) => p.workspaces).find((w) => w.id === id) : state.sentinel?.chats?.chats.find((c) => c.channel === channel);
};

/** What the effort reads of the app's state: the default, and each conversation's own pick. */
export interface EffortState {
  readonly prefs: { readonly effort?: Effort };
  readonly projects: ReadonlyArray<{ readonly workspaces: ReadonlyArray<{ readonly id: string; readonly effort?: Effort | null }> }>;
  readonly sentinel?: PickerState['sentinel'];
}

/**
 * How hard a conversation's agent thinks (undefined: Auto): its own pick (null is Auto picked
 * there), else the default. Not a conversation (the home composer): the default for new ones.
 */
export function effortIn(state: EffortState, channel: string): Effort | undefined {
  const id = channel.startsWith('ws:') ? channel.slice(3) : undefined;
  const own = (id ? state.projects.flatMap((p) => p.workspaces).find((w) => w.id === id) : state.sentinel?.chats?.chats.find((c) => c.channel === channel))?.effort;
  return own === null ? undefined : (own ?? state.prefs.effort);
}

/**
 * The agent a conversation runs on when it picked none, with its model, as the daemon decides it
 * (core/settings.ts chosenAgent): its project's own, else yours. `project`: where new work will be.
 * Claude's model is the model setting; another runtime's comes with the agent.
 */
export function agentWhenUnpicked(state: Pick<PickerState, 'prefs' | 'projects'>, channel: string, project?: string): { readonly runtime: string; readonly model?: string } {
  const at = state.projects.find((p) => (project !== undefined && p.id === project) || p.workspaces.some((w) => `ws:${w.id}` === channel));
  const agent = (at?.name !== undefined ? state.prefs.projectAgents?.[at.name] : undefined) ?? state.prefs.defaultAgent;
  const runtime = agent?.runtime ?? DEFAULT_RUNTIME;
  const model = agent?.model ?? (runtime === DEFAULT_RUNTIME ? state.prefs.model : undefined);
  return { runtime, ...(model ? { model } : {}) };
}

/** The picker for a conversation, or new work in `project`, from the agent it runs on when it picks none. */
export function agentPickerIn(state: PickerState, channel: string, draft?: (unpicked: string) => AgentRef | undefined, project?: string): AgentPicker {
  const unpicked = agentWhenUnpicked(state, channel, project);
  const { model: _setting, ...prefs } = state.prefs;
  return agentPicker({ ...state, prefs: { ...prefs, ...(unpicked.model ? { model: unpicked.model } : {}) } }, channel, unpicked.runtime, draft?.(unpicked.runtime), project);
}

/** The runtime a conversation runs on (its pick, else your default agent's). */
export function runtimeOf(state: PickerState, channel: string, defaultRuntime = DEFAULT_RUNTIME): string {
  return workspaceOf(state, channel)?.agent?.runtime ?? defaultRuntime;
}

/** A runtime's models: the ones of the subscription it runs on there, when you have several. */
function modelsOf(state: PickerState, r: RuntimeChoice, at: RunsFor): readonly RuntimeModel[] {
  if (!r.available) return [];
  const own = subscribedModels(state, at, r.id);
  if (own) return own;
  return r.id === DEFAULT_RUNTIME ? state.models : (r.models ?? [{ value: '', label: 'Default', description: `${r.label}'s choice` }]);
}

/** `draft`: a new worktree's own pick, before it exists (the New Worktree box); `project`: where it'll be. */
export function agentPicker(state: PickerState, channel: string, defaultRuntime = DEFAULT_RUNTIME, draft?: AgentRef, project?: string): AgentPicker {
  const conversation = channel === 'room' || channel === 'draft' ? undefined : channel;
  const ws = conversation ? workspaceOf(state, conversation) : undefined;
  const pinned = ws?.agent ?? (conversation ? undefined : draft);
  const runtime = pinned?.runtime ?? defaultRuntime;
  const model = modelRunIn(state, { channel, project }, runtime, (ws ? ws.model : draft?.model) ?? (runtime === defaultRuntime ? state.prefs.model : undefined) ?? '');
  const order = [...state.runtimes].sort((a, b) => Number(b.id === defaultRuntime) - Number(a.id === defaultRuntime));
  const groups = order.map((r): PickerGroup => ({
    runtime: r.id,
    label: r.label,
    available: r.available,
    ...(r.why ? { why: r.why } : {}),
    isDefault: r.id === defaultRuntime,
    current: r.id === runtime,
    models: modelsOf(state, r, { channel, project }).map((m) => ({ ...m, on: r.id === runtime && m.value === model })),
  }));
  const group = groups.find((g) => g.current);
  const picked = group?.models.find((m) => m.on);
  const modelWords = picked?.label ?? (model ? modelName(model) : 'Default');
  // A local model's row already says where it lives ("Lucebox · Qwen3.8 Flash Next"): not "Local model" before it.
  const label = runtime === defaultRuntime || (picked && localModelOf({ runtime, model })) ? modelWords : `${group?.label ?? runtime} · ${modelWords}`;
  return { ...(conversation ? { conversation } : {}), runtime, model, label, groups };
}

/**
 * What picking `model` of `runtime` does here. Same runtime: a model change (no new conversation).
 * Another runtime: an agent change (BLG-447 hands the conversation off). Your default's runtime picked
 * back is a pick too: a new default later doesn't move a conversation you chose an agent for. New
 * conversations only take your default agent's models here; another runtime is the new worktree's own pick.
 */
export function pickAction(picker: AgentPicker, group: Pick<PickerGroup, 'runtime' | 'label' | 'isDefault'>, model: string): PickAction | undefined {
  if (group.runtime === picker.runtime) return { kind: 'model', value: model };
  if (!picker.conversation) return group.isDefault ? { kind: 'model', value: model } : undefined;
  return { kind: 'agent', agent: { runtime: group.runtime, label: group.label, ...(model ? { model } : {}) } };
}

/**
 * The agent that actually runs in a workspace (BLG-448): its own pick, else the owner's default,
 * with the workspace's model. What a joined or asked worktree shows: the owner's, never the viewer's.
 */
export function placeAgent(ws: { readonly agent?: AgentRef; readonly model?: string }, fallback: AgentRef): AgentRef {
  const base = ws.agent ?? fallback;
  const model = ws.model ?? (ws.agent ? undefined : fallback.model);
  const { model: _m, ...ref } = base;
  return model ? { ...ref, model } : ref;
}

/** The agent and model a conversation runs on now, as an agent (what a task's page shows for its worktree). */
export function pickedAgent(p: Pick<AgentPicker, 'runtime' | 'model' | 'groups'>): AgentRef {
  const group = p.groups.find((g) => g.current);
  return { runtime: p.runtime, label: group?.label ?? p.runtime, ...(p.model ? { model: p.model } : {}) };
}
