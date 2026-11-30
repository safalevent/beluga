import { z } from 'zod';

/**
 * What a plan does once every milestone passed (beluga.json "planDone", B2-7): open its pull request,
 * merge its branch into main here, move its tasks to a status (a tracker like Jira follows through the
 * board's sync), or ask the plan's agent to do the project's own steps. Unset: a pull request on
 * GitHub, else merge here.
 */
export const PlanDone = z.discriminatedUnion('do', [
  z.object({ do: z.literal('pr') }).strict(),
  z.object({ do: z.literal('merge') }).strict(),
  z.object({ do: z.literal('status'), status: z.enum(['in_review', 'done']) }).strict(),
  z.object({ do: z.literal('agent'), prompt: z.string().trim().min(1).max(4000) }).strict(),
]);
export type PlanDone = z.infer<typeof PlanDone>;

/** What a project's plans do when it doesn't say: a pull request where it's on GitHub, else merge here. */
export const planDoneOr = (set: PlanDone | undefined, github: boolean): PlanDone => set ?? (github ? PR : MERGE);
const PR: PlanDone = { do: 'pr' };
const MERGE: PlanDone = { do: 'merge' };
