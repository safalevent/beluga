import { said } from '../core/outside/connector.js';
import { needOutside } from '../core/outside/launch.js';
import type { Session } from '../core/session.js';
import type { Args, Method } from './api.js';

/** What each `outside.*` method does (see outside-api.ts). Results never carry a token. */

type OutsideMethod = Extract<Method, `outside.${string}`>;
type OutsideHandlers = { readonly [M in OutsideMethod]: (s: Session, ...args: Args<M>) => unknown };

export const OUTSIDE_HANDLERS = {
  // A failure is an answer the page shows next to the field, not a failed call.
  'outside.connect': async (s, app, key) => {
    try {
      return { ok: true, ...(await needOutside(s).service.connect(app, key)) };
    } catch (err) {
      return { ok: false, error: said(err) };
    }
  },
  'outside.disconnect': (s, app) => needOutside(s).service.disconnect(app),
  'outside.repos': (s) => needOutside(s).choices(),
  'outside.setRepo': async (s, projectId, on, agreed) => {
    try {
      return await needOutside(s).service.setRepo(projectId, on, agreed ?? false);
    } catch (err) {
      return { ok: false, error: said(err) };
    }
  },
  'outside.ownerCode': (s, app) => needOutside(s).service.ownerCode(app),
} satisfies OutsideHandlers;
