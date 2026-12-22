import { describe, expect, it } from 'vitest';
import type { SharedPlan } from '../../src/core/team/model.js';
import { sharedPlanView } from '../../src/core/team/shared-view.js';

const shared: SharedPlan = {
  owner: 'peer-ata',
  ownerName: 'ata',
  id: 'plan-1',
  projectId: 'pk',
  title: 'Rate limits',
  rev: 3,
  status: 'active',
  reviews: [],
  updatedAt: 1000,
  body: {
    title: 'Rate limits',
    goal: 'Stop abuse of the API',
    milestones: [
      { id: 'm1', title: 'Limiter', criteria: ['429 after 100 calls'], tasks: [{ id: 'mw', title: 'Middleware', acceptance: [], blockedBy: [], issueId: 'their-issue' }] },
      { id: 'm2', title: 'Dashboard', criteria: [], tasks: [{ id: 'ui', title: 'Usage page', acceptance: [], blockedBy: ['mw'] }] },
    ],
  },
};

describe('sharedPlanView', () => {
  it('is never passable from here', () => {
    const view = sharedPlanView(shared);
    expect(view.plan.body).toBeUndefined();
    expect(view.plan.draft).toBe(shared.body);
  });
});
