/**
 * Where you left each plan: on its page (the plan, its chat beside it) or in its whole conversation
 * (the head Claude's chat, full size). Its sidebar row opens it there again. Plain data here; the
 * hook that keeps it is in use-plan-place.ts.
 */
import { type PlansState, planForHome } from '@beluga/core/plans/model.js';

export type PlanPlace = 'plan' | 'chat';

/** The plans left in their whole conversation (the page is the default, so only these are kept). */
export type PlanPlaces = readonly string[];

export const PLAN_PLACE_KEY = 'beluga.plan.place.v1';
/** How many are remembered (the oldest are forgotten). */
const REMEMBERED = 200;

/** Which plan this view is, and how it's shown: its page, or its own worktree (its whole conversation). */
export function placeOfView(plans: PlansState, view: { readonly kind: string; readonly id?: string }): { readonly planId: string; readonly place: PlanPlace } | undefined {
  if (view.kind === 'plan' && view.id) return { planId: view.id, place: 'plan' };
  if (view.kind !== 'workspace' || !view.id) return undefined;
  const plan = planForHome(plans, `ws:${view.id}`);
  return plan ? { planId: plan.id, place: 'chat' } : undefined;
}

export const placeOf = (places: PlanPlaces, planId: string): PlanPlace => (places.includes(planId) ? 'chat' : 'plan');

export function withPlace(places: PlanPlaces, planId: string, place: PlanPlace): PlanPlaces {
  const rest = places.filter((x) => x !== planId);
  return place === 'chat' ? [...rest, planId].slice(-REMEMBERED) : rest;
}

/** Saved places made whole (anything that isn't a plan id is forgotten). */
export function readPlaces(raw: unknown): PlanPlaces {
  return Array.isArray(raw) ? raw.filter((x): x is string => typeof x === 'string').slice(-REMEMBERED) : [];
}
