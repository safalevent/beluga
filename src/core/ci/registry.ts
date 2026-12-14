import type { AfterDeployWatch } from './after-deploy.js';
import type { GitHubCi } from './ci.js';

/** Which GitHub Actions serve a session (the daemon's), so the API can reach them. */
const services = new WeakMap<object, GitHubCi>();

export const attachCi = (session: object, ci: GitHubCi): void => void services.set(session, ci);
export const detachCi = (session: object): void => void services.delete(session);

/** The session's GitHub Actions, or a clear error where there are none (the terminal on its own). */
export function needCi(session: object): GitHubCi {
  const ci = services.get(session);
  if (!ci) throw new Error('GitHub Actions need the Beluga app (its daemon): they are not available here.');
  return ci;
}

/** The session's Archive or Delete ▸ When the Deploy Succeeds (core/ci/after-deploy.ts). */
const watches = new WeakMap<object, AfterDeployWatch>();

export const attachAfterDeploy = (session: object, watch: AfterDeployWatch): void => void watches.set(session, watch);
export const detachAfterDeploy = (session: object): void => void watches.delete(session);

export function needAfterDeploy(session: object): AfterDeployWatch {
  const watch = watches.get(session);
  if (!watch) throw new Error('Waiting for a deploy needs the Beluga app (its daemon): it is not available here.');
  return watch;
}
