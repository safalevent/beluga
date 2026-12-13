import { useEffect } from 'react';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { navRestoring } from '../lib/nav.js';
import { panelChosenOpen } from '../lib/panel.js';
import { getPrefs, setPrefs, subscribePrefs } from '../lib/prefs.js';
import { PLAN_PLACE_KEY, type PlanPlace, type PlanPlaces, planChatOf, readPlaces, reopenOf, withPanel, withPlace } from './plan-place.js';

let places: PlanPlaces = load();

/**
 * Mounted once (App): keeps how you last saw each plan in the chats. Its whole conversation on
 * screen (however you got there, a plan made in it too) records the chat, but not when Back or
 * Forward shows it (BLG-1270: Back from the plan's page doesn't undo Open the Whole Plan). While
 * it shows, the right panel being open or closed is kept with it.
 */
export function useRememberPlanPlace(client: SocketClient): void {
  useEffect(() => {
    let seen: string | undefined;
    /** Whether the plan whose conversation is on screen changed. */
    const onView = (): boolean => {
      const state = client.store.getState();
      const planId = planChatOf(state.plans, state.view);
      if (planId === seen) return false;
      seen = planId;
      if (planId && !navRestoring()) rememberPlanPlace(planId, 'chat');
      return true;
    };
    // The panel as it ends up (after Back puts a page's panels back, or a row reopens a chat).
    let queued = false;
    const onPanel = (): void => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        const state = client.store.getState();
        const planId = planChatOf(state.plans, state.view);
        if (planId) save(withPanel(places, planId, panelChosenOpen(getPrefs())));
      });
    };
    onView();
    onPanel();
    const offStore = client.store.subscribe(() => {
      if (onView()) onPanel();
    });
    const offPrefs = subscribePrefs(onPanel);
    return () => {
      offStore();
      offPrefs();
    };
  }, [client]);
}

/** Its row in the chats opens a plan the way you last saw it; the conversation with its right panel as it was. */
export function reopenPlan(plan: { readonly id: string; readonly home: string }, go: { readonly open: (id: string) => void; readonly openWorktree: (ws: string) => void }): void {
  const to = reopenOf(places, plan);
  if (to.kind === 'plan') return go.open(plan.id);
  go.openWorktree(to.ws);
  // In the same step as the chat showing (it's on screen at once): the panel is kept for this plan, not the one you left.
  if (to.panel !== undefined && getPrefs().inspector !== to.panel) setPrefs({ inspector: to.panel });
}

/** You saw a plan this way in the chats (its page, opened from there: Open the Whole Plan, Open Plan). */
export function rememberPlanPlace(planId: string, place: PlanPlace): void {
  save(withPlace(places, planId, place));
}

function load(): PlanPlaces {
  try {
    return readPlaces(JSON.parse(localStorage.getItem(PLAN_PLACE_KEY) ?? '[]'));
  } catch {
    return [];
  }
}

function save(next: PlanPlaces): void {
  if (next === places) return;
  places = next;
  try {
    localStorage.setItem(PLAN_PLACE_KEY, JSON.stringify(next));
  } catch {
    // Kept for this session.
  }
}
