import type { Action, DomainState } from '../core/store.js';
import type { Project } from '../workspaces/types.js';

/**
 * This computer's state as your app on another computer gets it (a screen of kind `machine`), which
 * keeps it on disk there (cache.ts): all of it but your agent subscriptions. Their names, plans and
 * what they've used stay on this computer, so over there a chat only shows its agent. So do the
 * hashes of its env files (envSnapshot, envKept): a weak value could be guessed from its key's hash.
 */
export function stateForMachine(state: DomainState): DomainState {
  return { ...state, prefs: { ...state.prefs, subscriptions: {}, subscriptionPicks: {} }, subscriptionState: {}, guestTriage: {}, projects: withoutPrivate(state.projects) };
}

/** The same for an action on its way there. It's still sent (its number is the next one), with nothing of them in it. */
export function actionForMachine(action: Action): Action {
  switch (action.type) {
    case 'prefs':
      return { ...action, prefs: Object.fromEntries(Object.entries(action.prefs).filter(([name]) => name !== 'subscriptions' && name !== 'subscriptionPicks')) };
    case 'subscription_state':
      return { ...action, states: {} };
    case 'projects':
      return { ...action, projects: withoutPrivate(action.projects) };
    default:
      return action;
  }
}

const withoutPrivate = (projects: readonly Project[]): Project[] => projects.map((p) => (p.workspaces.some((w) => w.subscription || w.envSnapshot || w.envKept) ? { ...p, workspaces: p.workspaces.map(({ subscription: _pick, envSnapshot: _env, envKept: _kept, ...w }) => w) } : p));
