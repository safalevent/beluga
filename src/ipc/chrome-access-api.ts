import { z } from 'zod';

/**
 * Claude in Chrome, your answers (core/chrome-access.ts): the projects where your own agent uses
 * Chrome without asking, and your last answers, allowed or declined. Browser-safe: zod only.
 */

export const CHROME_ACCESS_API = {
  // → { projects: [{ root, name, at }], log: [{ at, who, step, project?, answer }] } (newest answer first).
  'chrome.access': { args: z.tuple([]) },
  // Ask again before your agent uses Chrome in that project (by its folder). → whether it was allowed.
  'chrome.revoke': { args: z.tuple([z.string().min(1).max(4096)]) },
  // Forget the answers listed (the projects allowed stay).
  'chrome.clearLog': { args: z.tuple([]) },
} as const;
