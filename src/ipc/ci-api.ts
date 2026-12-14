import { z } from 'zod';

/**
 * A project's GitHub Actions in the API (see api.ts): its runs on Project Home and in Actions, a
 * run's page (jobs, steps, the workflow as a graph), and its workflows. Through gh (core/ci).
 * Browser-safe: zod only.
 */

const projectId = z.string().min(1).max(200);
const id = z.number().int().positive().max(Number.MAX_SAFE_INTEGER);
const force = z.object({ force: z.boolean().optional() }).strict().optional();

export const CI_API = {
  /** A project's latest workflow runs (one workflow's by its file's path, one branch's), `force` to ask GitHub again. */
  'ci.runs': { args: z.tuple([projectId, z.object({ workflow: z.string().max(300).optional(), branch: z.string().max(300).optional(), force: z.boolean().optional() }).strict().optional()]) },
  /** One run with its jobs and their steps, and the workflow file it ran. */
  'ci.run': { args: z.tuple([projectId, id, force]) },
  /** The project's workflows, each with its file (from its folder when it's there). */
  'ci.workflows': { args: z.tuple([projectId, force]) },
  /** The end of a job's log, where it failed. */
  'ci.log': { args: z.tuple([projectId, id]) },
  /** Run it again: only the failed jobs (`failed`), or all of it. */
  'ci.rerun': { args: z.tuple([projectId, id, z.object({ failed: z.boolean().optional() }).strict().optional()]) },
  /** Stop a run that's going. */
  'ci.cancel': { args: z.tuple([projectId, id]) },
  /** What ran after a merge: every run and deployment on its merge commit, as stages (core/ci/deploy.ts). */
  'ci.deploy': { args: z.tuple([projectId, z.string().regex(/^[0-9a-f]{7,64}$/i), force]) },
  /** A worktree whose merge's deploy failed: its agent finds out why and fixes it (it asks first, on the Mac). */
  'ci.investigateDeploy': { args: z.tuple([z.string().min(1).max(200)]) },
  /** A merged worktree is archived or deleted once its deploy passes (null: not anymore). A failed deploy keeps it, and says so in its chat. */
  'ci.afterDeploy': { args: z.tuple([z.string().min(1).max(200), z.enum(['archive', 'delete']).nullish()]) },
} as const;
