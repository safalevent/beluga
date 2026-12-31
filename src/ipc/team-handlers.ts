import type { Session } from '../core/session.js';
import { TeamAssign } from '../core/team/assign.js';
import { TeamKnocks } from '../core/team/knock.js';
import { TeamEnv } from '../core/team/env-share.js';
import { needTeam } from '../core/team/launch.js';
import { TeamInvites } from '../core/team/project-invites.js';
import { TeamPlans } from '../core/team/plan-share.js';
import type { Args, Method } from './api.js';

/** What each `team.*` method does (see team-api.ts): you act as yourself. */

type TeamMethod = Extract<Method, `team.${string}`>;
type TeamHandlers = { readonly [M in TeamMethod]: (s: Session, ...args: Args<M>) => unknown };

export const TEAM_HANDLERS = {
  'team.answer': (s, peerId, projectId, yes) => needTeam(s).answer(peerId, projectId, yes),
  'team.leave': (s, projectId, peerId) => needTeam(s).leave(projectId, peerId),
  'team.remove': (s, projectId, peerId) => needTeam(s).remove(projectId, peerId),
  'team.invite': (s, projectId, peerId) => needTeam(s).part(TeamInvites).invite(projectId, peerId),
  'team.join': (s, id, projectId) => needTeam(s).part(TeamInvites).answer(id, projectId ?? undefined),
  'team.befriend': (s, projectId, peerId) => needTeam(s).befriend(projectId, peerId),
  'team.ackAssignment': (s, issueId) => needTeam(s).part(TeamAssign).ack(issueId),
  'team.sharePlan': (s, planId, on) => needTeam(s).part(TeamPlans).share(planId, on),
  'team.reviewPlan': (s, owner, planId, review) => needTeam(s).part(TeamPlans).review(owner, planId, review),
  'team.applySuggestion': (s, planId, reviewId) => needTeam(s).part(TeamPlans).apply(planId, reviewId),
  'team.dismissSuggestion': (s, planId, reviewId) => needTeam(s).part(TeamPlans).dismiss(planId, reviewId),
  'team.knock': (s, issueId, peerId, note) => needTeam(s).part(TeamKnocks).knock(issueId, peerId, note),
  'team.cancelKnock': (s, id) => needTeam(s).part(TeamKnocks).cancel(id),
  'team.answerKnock': (s, id, answer) => needTeam(s).part(TeamKnocks).answer(id, answer),
  'team.envDecide': (s, id, choice, picked) => needTeam(s).part(TeamEnv).decide(id, choice, picked),
  'team.envOfferAsk': (s, id, picked) => needTeam(s).part(TeamEnv).askOffer(id, picked),
  'team.envOfferSkip': (s, id) => needTeam(s).part(TeamEnv).skipOffer(id),
  'team.envForget': (s, projectId) => needTeam(s).part(TeamEnv).forget(projectId),
  'team.envShare': (s, projectId, refs) => needTeam(s).part(TeamEnv).share(projectId, refs),
  'team.envFetch': (s, projectId, refs) => needTeam(s).part(TeamEnv).fetch(projectId, refs),
  'team.envUse': (s, id) => needTeam(s).part(TeamEnv).use(id),
  'team.envSkip': (s, id) => needTeam(s).part(TeamEnv).skip(id),
  'team.envRefresh': (s, projectId) => needTeam(s).part(TeamEnv).refresh(projectId),
} satisfies TeamHandlers;
