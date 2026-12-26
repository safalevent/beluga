import { sameRepo } from '../../shared/repo-key.js';
import type { StepProject } from './model.js';

/** The project here that is the same as another computer's: the same origin, else the same name. */
export function findProject(projects: readonly { readonly id: string; readonly name: string; readonly origin?: string }[], ref: StepProject): string | undefined {
  const origin = ref.origin;
  const byOrigin = origin ? projects.find((p) => p.origin && sameRepo(p.origin, origin)) : undefined;
  return (byOrigin ?? projects.find((p) => p.name.toLowerCase() === ref.name.toLowerCase()))?.id;
}
