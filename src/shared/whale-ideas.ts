/**
 * Whales people have (docs/sentinel-bots.md, Making one): what each does, and the words that make one.
 * The New Whale page and the phone show the same ones. Each is something a whale can do with the
 * triggers and steps there are (core/sentinel/model.ts). Browser-safe: data and pure functions.
 */

/** What an idea only works with. Nothing: it works for everybody. */
export type IdeaNeeds = 'github' | 'stripe';

export interface WhaleIdea {
  readonly id: string;
  readonly label: string;
  readonly say: string;
  readonly needs?: IdeaNeeds;
}

export const WHALE_IDEAS: readonly WhaleIdea[] = [
  { id: 'morning', label: 'Reads me the morning', say: 'Every weekday at 8, tell me what changed in my projects and what needs me first' },
  { id: 'site', label: 'Watches my site', say: 'When my website stops answering, tell me at once, and again when it is back' },
  { id: 'tests', label: 'Fixes failing tests', say: 'When the tests fail on GitHub, find out why, fix it and open a pull request for me', needs: 'github' },
  { id: 'revenue', label: 'Counts my revenue', say: 'Every morning at 8, keep yesterday’s Stripe revenue and show it on my dashboard', needs: 'stripe' },
  { id: 'week', label: 'Sums up the week', say: 'Every Friday at 16:00, sum up the week: what shipped, what is stuck and what is next' },
  { id: 'downloads', label: 'Sorts my Downloads', say: 'When a PDF lands in Downloads, tell me in one line what it is and where it belongs' },
  { id: 'reviews', label: 'Reviews pull requests', say: 'When a pull request opens on GitHub, review it and tell me what I should look at', needs: 'github' },
  { id: 'issues', label: 'Answers new issues', say: 'When an issue opens on GitHub, find out what it is about and draft an answer for me', needs: 'github' },
  { id: 'standup', label: 'Writes my standup', say: 'Every weekday at 9:15, write my standup from yesterday’s commits, in three short lines' },
  { id: 'meetings', label: 'Prepares my meetings', say: 'Every weekday at 7:30, read my calendar and tell me what to know before each meeting' },
  { id: 'triage', label: 'Triages bugs', say: 'When an issue gets the label “bug” on GitHub, find the likely cause in the code and tell me how bad it is', needs: 'github' },
  { id: 'support', label: 'Sorts support mail', say: 'Every hour, sort the new support mail: what is urgent, what is a bug, and a draft for the easy ones' },
  { id: 'deploys', label: 'Explains failed deploys', say: 'When a deploy fails on GitHub, find out what broke it and tell me how to fix it', needs: 'github' },
  { id: 'disk', label: 'Watches my disk space', say: 'When my disk has less than 20 GB free, tell me what takes the most room and what can go' },
  { id: 'dependencies', label: 'Updates dependencies', say: 'Every Monday at 7, update the dependencies that are safe to update, run the tests and open a pull request for me', needs: 'github' },
  { id: 'mail', label: 'Sums up my mail', say: 'Every weekday at 17:00, sum up today’s mail and tell me who still waits for an answer' },
  { id: 'docs', label: 'Finds stale docs', say: 'Every Monday at 10, compare the docs with last week’s changes and tell me which pages are out of date' },
  { id: 'payments', label: 'Follows failed payments', say: 'When a payment fails on Stripe, tell me whose it was and draft a short note to them', needs: 'stripe' },
  { id: 'release', label: 'Drafts release notes', say: 'Every Friday at 15:00, draft release notes from what was merged this week' },
  { id: 'security', label: 'Looks for security holes', say: 'Every Wednesday at 6, look through the week’s code changes for security problems and tell me only the real ones' },
  { id: 'ci', label: 'Watches CI', say: 'Every weekday at 17:00, look at today’s GitHub Actions runs and tell me which tests are flaky or got slower', needs: 'github' },
  { id: 'worktrees', label: 'Tidies old worktrees', say: 'Every Sunday at 18:00, list the worktrees I have not used for two weeks and ask me which ones to archive' },
  { id: 'incidents', label: 'Keeps incident notes', say: 'When my website stops answering, write down when it began, what changed just before and what brought it back' },
  { id: 'signups', label: 'Counts sign-ups', say: 'Every morning at 8, count yesterday’s sign-ups in my database and show them on my dashboard' },
];

/** How many show at once. */
export const IDEAS_SHOWN = 8;

/**
 * The order for somebody: when it is known what they have, what fits it comes first, one of those and
 * one for everybody in turn, and what needs something they lack comes last.
 */
export function ideasFor(has: ReadonlySet<IdeaNeeds>): readonly WhaleIdea[] {
  if (!has.size) return WHALE_IDEAS;
  const fit = WHALE_IDEAS.filter((x) => x.needs && has.has(x.needs));
  const any = WHALE_IDEAS.filter((x) => !x.needs);
  const turns = Array.from({ length: Math.max(fit.length, any.length) }, (_, i) => [fit[i], any[i]]).flat();
  return [...turns.filter((x): x is WhaleIdea => x !== undefined), ...WHALE_IDEAS.filter((x) => x.needs && !has.has(x.needs))];
}

/** Those shown at a turn of “More Ideas”; after the last ones the first come again. */
export function ideasAt(ideas: readonly WhaleIdea[], turn: number): readonly WhaleIdea[] {
  const start = (turn % Math.ceil(ideas.length / IDEAS_SHOWN)) * IDEAS_SHOWN;
  return ideas.slice(start, start + IDEAS_SHOWN);
}
