import { z } from 'zod';
import { PlanOpSchema } from './plans-api.js';

/**
 * Team boards in the API (see api.ts): friends on the same GitHub repository who said yes keep
 * one board (core/team). The Mac app's offers, team badge and menus, and the phone's cards.
 * Browser-safe: zod only.
 */

const peerId = z.string().regex(/^[\w-]{32}$/);
const projectId = z.string().min(1).max(200);
const planId = z.string().min(1).max(60);
const reviewId = z.string().regex(/^[\w-]{8,40}$/);
const knockId = z.string().regex(/^[\w-]{8,40}$/);
const envId = z.string().regex(/^[\w-]{8,40}$/);
const envRefs = z.array(z.object({ path: z.string().min(1).max(400), key: z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(128) }).strict()).min(1).max(200);

export const TEAM_API = {
  // An offer to team up on a project: Team Up (true) or Not Now (false). Nothing is shared until both say yes.
  'team.answer': { args: z.tuple([peerId, projectId, z.boolean()]) },
  // Leave a project's team (one teammate, or everyone): your tasks stay on your board, they stop staying in step.
  'team.leave': { args: z.tuple([projectId, peerId.optional()]) },
  // Take one teammate off a project's team, for everyone (BLG-1292): anyone on the team can; their tasks stay theirs.
  'team.remove': { args: z.tuple([projectId, peerId]) },
  // Ask a friend to work on a project as a team when it has no repository they could have too (project, friend) → { name }.
  'team.invite': { args: z.tuple([projectId, peerId]) },
  // Such an invitation of a friend's (its id): your project for it, or none: Not Now.
  'team.join': { args: z.tuple([z.string().regex(/^[\w-]{8,40}$/), projectId.nullish()]) },
  // Ask someone on a project's team who isn't your friend to be friends (BLG-510): it reaches them through the team; added only if they accept → their name.
  'team.befriend': { args: z.tuple([projectId, peerId]) },
  // A task a teammate gave you: you've seen it (it leaves your inbox; it stays yours).
  'team.ackAssignment': { args: z.tuple([z.string().min(1).max(40)]) },
  // Share Plan with Team (true) or Stop Sharing (false): teammates see its draft read-only, with live changes.
  'team.sharePlan': { args: z.tuple([planId, z.boolean()]) },
  // Your word on a plan a teammate shared with you: a comment, an approval, or changes you suggest (the plan's edit ops).
  'team.reviewPlan': { args: z.tuple([peerId, planId, z.object({ kind: z.enum(['comment', 'approve', 'suggest']), text: z.string().max(8000).optional(), ops: z.array(PlanOpSchema).min(1).max(40).optional() })]) },
  // A teammate's suggested changes to your plan: in (as your edit), or set aside.
  'team.applySuggestion': { args: z.tuple([planId, reviewId]) },
  'team.dismissSuggestion': { args: z.tuple([planId, reviewId]) },
  // Knock on the worktree a teammate is doing a task in (BLG-416): they let you in as a viewer or an editor. Optional: which teammate, a few words.
  'team.knock': { args: z.tuple([z.string().min(1).max(40), peerId.optional(), z.string().max(500).optional()]) },
  // Take a knock of yours back (or clear one they answered).
  'team.cancelKnock': { args: z.tuple([knockId]) },
  // A teammate knocking on your worktree: let them in as a viewer ('view') or an editor ('contribute'), or not now ('decline').
  'team.answerKnock': { args: z.tuple([knockId, z.enum(['view', 'contribute', 'decline'])]) },
  // A teammate asks for .env keys their Mac lacks (BLG-1071), names only: Send Once, Always for This Team, or Don't Send → { sent, waiting? }.
  // Optional: only these of the keys asked go (BLG-1363); none of them is Don't Send.
  'team.envDecide': { args: z.tuple([envId, z.enum(['once', 'always', 'never']), envRefs.optional()]) },
  // A teammate has keys this Mac lacks (BLG-1363): ask them for these (all when none given) → { asked }, or Not Now (not offered from them again).
  'team.envOfferAsk': { args: z.tuple([envId, envRefs.optional()]) },
  'team.envOfferSkip': { args: z.tuple([envId]) },
  // Take Always for This Team back for a project: teammates' asks for its env wait for you again.
  'team.envForget': { args: z.tuple([projectId]) },
  // Share these keys' values with the team (BLG-1071): they become the newest version, and every teammate hears of it (names only) → { shared }.
  'team.envShare': { args: z.tuple([projectId, envRefs]) },
  // Use Theirs / Fetch: ask the teammate with the newest value for these keys; yours are replaced when it comes → { asked }.
  'team.envFetch': { args: z.tuple([projectId, envRefs]) },
  // A teammate's share: Use Them (it comes from whoever has it and is online) → { asked }, or Not Now (that version isn't asked about again).
  'team.envUse': { args: z.tuple([envId]) },
  'team.envSkip': { args: z.tuple([envId]) },
  // Look at a project's env files again, for how its keys stand with the team (the Environment settings opening).
  'team.envRefresh': { args: z.tuple([projectId]) },
} as const;
