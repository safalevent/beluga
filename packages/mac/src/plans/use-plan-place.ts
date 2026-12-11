import { useEffect } from 'react';
import { useApp } from '../lib/beluga.js';
import { PLAN_PLACE_KEY, type PlanPlace, type PlanPlaces, placeOf, placeOfView, readPlaces, withPlace } from './plan-place.js';

function load(): PlanPlaces {
  try {
    return readPlaces(JSON.parse(localStorage.getItem(PLAN_PLACE_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

let places: PlanPlaces = load();

function save(next: PlanPlaces): void {
  places = next;
  try {
    localStorage.setItem(PLAN_PLACE_KEY, JSON.stringify(next));
  } catch {
    // Kept for this session.
  }
}

/** Where a plan was left: its page, or its whole conversation. */
export const planPlace = (planId: string): PlanPlace => placeOf(places, planId);

/** Keeps where you are in a plan (its page or its whole conversation), so its row brings you back there. */
export function useRememberPlanPlace(): void {
  const at = useApp((st) => placeOfView(st.plans, st.view));
  const planId = at?.planId;
  const place = at?.place;
  useEffect(() => {
    if (!planId || !place || placeOf(places, planId) === place) return;
    save(withPlace(places, planId, place));
  }, [planId, place]);
}
