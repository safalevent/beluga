/**
 * Where a branch's merge request is opened on a git host that isn't GitHub (cnb.cool, GitLab, Gitee,
 * Bitbucket, Azure DevOps, a company server). Only git is used, never a host's API or token: the link the host
 * itself printed while the branch was pushed, else the page a well-known host opens one at, else the
 * repository's own page.
 */

import { azureNewPrPage, azureRepoOfUrl } from './azure.js';

/** origin's address as a web page: https://host/owner/repo (undefined: a path on disk, or not an address). */
export function webOfRemote(url: string): string | undefined {
  const u = url.trim();
  const scp = /^(?:[\w.-]+@)?([\w.-]+):(?!\/)(.+?)(?:\.git)?\/?$/.exec(u);
  if (scp && !/^[a-z]+:\/\//i.test(u)) return `https://${scp[1]!.toLowerCase()}/${scp[2]}`;
  const m = /^(?:https?|ssh|git):\/\/(?:[^@/]+@)?([^/:]+)(?::\d+)?\/(.+?)(?:\.git)?\/?$/i.exec(u);
  return m ? `https://${m[1]!.toLowerCase()}/${m[2]}` : undefined;
}

/** The first web address in what the host said while pushing ("remote: …"), undefined when it gave none. */
export function linkFromPush(said: string): string | undefined {
  for (const line of said.split('\n')) {
    if (!/^remote:/i.test(line.trim())) continue;
    const m = /https?:\/\/[^\s'"<>]+/.exec(line);
    if (m) return m[0].replace(/[.,;)]+$/, '');
  }
  return undefined;
}

/** Where to open a merge request of `branch` into `base`: a well-known host's new-merge-request page, else the repository's page. */
export function mergeRequestPage(remoteUrl: string, branch: string, base: string): string | undefined {
  // Azure DevOps first: its SSH address (ssh.dev.azure.com:v3/…) isn't its web page's.
  const azure = azureRepoOfUrl(remoteUrl);
  if (azure) return azureNewPrPage(azure, branch, base);
  const web = webOfRemote(remoteUrl);
  if (!web) return undefined;
  const host = new URL(web).hostname;
  const b = encodeURIComponent(branch);
  const to = encodeURIComponent(base);
  if (host === 'gitee.com') return `${web}/compare/${to}...${b}`;
  if (host === 'bitbucket.org') return `${web}/pull-requests/new?source=${b}&dest=${to}`;
  if (host === 'gitlab.com' || host.startsWith('gitlab.')) return `${web}/-/merge_requests/new?merge_request%5Bsource_branch%5D=${b}&merge_request%5Btarget_branch%5D=${to}`;
  return web;
}
