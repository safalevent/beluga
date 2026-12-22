import type { Approval } from './store.js';

/** One Always an approval offers: the answer it sends, and the words on its button. */
export interface AlwaysChoice {
  readonly answer: 'always' | 'project' | 'message';
  readonly label: string;
}

export const FOR_MESSAGE = 'Allow for this message';

/**
 * The Always buttons an approval offers, from the approval itself (B2-137), so the Mac's card, its
 * other rows, the Inspector and the phone offer the same. None for a chain, a secret asked once, or
 * any other `once` card but your agent's Chrome in a project.
 */
export function alwaysChoices(a: Pick<Approval, 'kind' | 'once' | 'project' | 'words' | 'message'>): AlwaysChoice[] {
  if (a.kind === 'chain' || a.words) return [];
  const forProject = a.project ? [{ answer: 'project' as const, label: `Always for ${a.project}` }] : [];
  // A .env file: Always for its project, or in every project.
  if (a.kind === 'secret') return a.once ? [] : [...forProject, { answer: 'always', label: 'Always' }];
  // A factory's agent: the rest of its commands for this message (machines/factory-asks.ts).
  const forMessage = a.message ? [{ answer: 'message' as const, label: FOR_MESSAGE }] : [];
  if (a.once) return a.kind === 'tool' ? [...forProject, ...forMessage] : [];
  return [{ answer: 'always', label: 'Always allow' }];
}
