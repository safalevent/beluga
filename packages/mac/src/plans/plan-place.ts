/**
 * How you last saw each plan in the chats: its page (the plan, its chat beside it) or its whole
 * conversation (the chat, the plan in its Plan tab), and for the conversation whether the right
 * panel was open. Its sidebar row opens it that way again. What records it is in use-plan-place.ts:
 * the conversation on screen (not by Back or Forward), or the page opened from the chats (never from Work).
 * Plain data here.
 */
import { type PlansState, planForHome } from '@beluga/core/plans/model.js';
import type { View } from '@beluga/core/store.js';

export type PlanPlace = 'plan' | 'chat';

/** One plan's last view; `panel`: the right panel was open in its conversation (unset: never seen there). */
export interface PlanSpot {
  readonly id: string;
  readonly place: PlanPlace;
  readonly panel?: boolean;
}

/** The plans seen in the chats, the most recent last. */
export type PlanPlaces = readonly PlanSpot[];

/** What a plan's row opens: its page, or its worktree's chat (with the right panel as it was). */
export type PlanReopen = { readonly kind: 'plan' } | { readonly kind: 'chat'; readonly ws: string; readonly panel?: boolean };

export const PLAN_PLACE_KEY = 'beluga.plan.place.v1';
/** How many are remembered (the oldest are forgotten). */
const REMEMBERED = 200;

export const placeOf = (places: PlanPlaces, planId: string): PlanPlace => spotOf(places, planId)?.place ?? 'plan';

export const panelOf = (places: PlanPlaces, planId: string): boolean | undefined => spotOf(places, planId)?.panel;

/** What the row of this plan opens. */
export function reopenOf(places: PlanPlaces, plan: { readonly id: string; readonly home: string }): PlanReopen {
  if (placeOf(places, plan.id) !== 'chat' || !plan.home.startsWith('ws:')) return { kind: 'plan' };
  const panel = panelOf(places, plan.id);
  return { kind: 'chat', ws: plan.home.slice(3), ...(panel === undefined ? {} : { panel }) };
}

/** The plan whose whole conversation is on screen (its worktree's chat). */
export function planChatOf(plans: PlansState, view: View): string | undefined {
  return view.kind === 'workspace' ? planForHome(plans, `ws:${view.id}`)?.id : undefined;
}

/** Work's pages: a plan opened from them shows its page, and isn't how you saw it in the chats. */
const WORK: ReadonlySet<View['kind']> = new Set(['plans', 'tasks', 'task', 'issues', 'gh_issue', 'pulls', 'actions', 'gh_run']);

/**
 * How `view` shows a plan in the chats, coming from `from` (the view before it): its whole
 * conversation, or its page (however it was opened, but not from Work). Undefined: it says nothing.
 */
export function seenAs(plans: PlansState, view: View, from: View | undefined): { readonly id: string; readonly place: PlanPlace } | undefined {
  const chat = planChatOf(plans, view);
  if (chat) return { id: chat, place: 'chat' };
  if (view.kind !== 'plan' || (from && WORK.has(from.kind))) return undefined;
  return plans.plans.some((p) => p.id === view.id) ? { id: view.id, place: 'plan' } : undefined;
}

export const withPlace =(places: PlanPlaces, planId: string, place: PlanPlace): PlanPlaces => withSpot(places, planId, { place });

export const withPanel = (places: PlanPlaces, planId: string, panel: boolean): PlanPlaces => withSpot(places, planId, { panel });

/** Saved places made whole: the old list of plan ids (each left in its conversation) too. */
export function readPlaces(raw: unknown): PlanPlaces {
  if (!Array.isArray(raw)) return [];
  return raw.flatMap((x): PlanSpot[] => (typeof x === 'string' ? [{ id: x, place: 'chat' }] : isSpot(x) ? [spotFrom(x)] : [])).slice(-REMEMBERED);
}

const spotOf = (places: PlanPlaces, planId: string): PlanSpot | undefined => places.find((x) => x.id === planId);

/** The plan's spot changed: it moves to the end (the most recent). Unchanged: the same list. */
function withSpot(places: PlanPlaces, planId: string, change: Partial<Omit<PlanSpot, 'id'>>): PlanPlaces {
  const before = spotOf(places, planId);
  const next: PlanSpot = { id: planId, place: 'plan', ...before, ...change };
  if (before && before.place === next.place && before.panel === next.panel) return places;
  return [...places.filter((x) => x.id !== planId), next].slice(-REMEMBERED);
}

function isSpot(x: unknown): x is PlanSpot {
  if (!x || typeof x !== 'object') return false;
  const s = x as Record<string, unknown>;
  return typeof s.id === 'string' && (s.place === 'plan' || s.place === 'chat') && (s.panel === undefined || typeof s.panel === 'boolean');
}

const spotFrom = (s: PlanSpot): PlanSpot => ({ id: s.id, place: s.place, ...(s.panel === undefined ? {} : { panel: s.panel }) });
