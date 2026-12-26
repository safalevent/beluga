import { redactSecrets } from '../../shared/steps.js';
import { humanizeLine } from '../../shared/step-titles.js';

/**
 * What a sentinel's agent looked at and did on the way, in lines a person reads ("Read
 * src/server.ts", "Looked back at my last runs"): kept with the run or the thought, so it can say
 * how it got there after its conversation is gone. Its own bookkeeping is left out.
 */

export const LOOKED_MAX = 24;
const LINE_MAX = 120;

/** Its own tools, as it would say them; '': nothing to tell. */
const OWN: Readonly<Record<string, string>> = {
  sentinel_runs: 'Looked back at my last runs',
  sentinel_get: 'Looked at how I am set up',
  sentinel_list: 'Looked at the other whales',
  sentinel_try_source: 'Tried where a number comes from',
  sentinel_measure: 'Kept what I measured',
  sentinel_think_again: 'Set myself a time to look again',
  sentinel_tell_user: 'Wrote to you on the way',
  sentinel_ask_user: 'Left you a question',
  sentinel_conclude: '',
  sentinel_stop: '',
  metric_list: 'Looked at the numbers I keep',
  metric_read: 'Looked at the numbers I keep',
  dashboard_list: 'Looked at your dashboards',
  task_list: 'Looked through your tasks',
  task_get: 'Read one of your tasks',
  task_create: 'Made a task',
};
const QUIET = new Set(['ToolSearch', 'TodoWrite', 'BashOutput', 'KillShell', 'KillBash', 'ExitPlanMode']);

/** Commands people know by what they are for. */
const COMMANDS: ReadonlyArray<readonly [RegExp, string]> = [
  [/^git (log|show|diff|blame)\b/, 'Read what changed in the code'],
  [/^git (status|branch|fetch|remote|rev-parse|rev-list)\b/, 'Looked at where the code stands'],
  [/^gh pr (list|status|view|checks|diff)\b/, 'Looked at the pull requests'],
  [/^gh issue (list|status|view)\b/, 'Looked at the issues'],
  [/^gh (run|workflow) (list|view|watch)\b/, 'Looked at the checks on GitHub'],
  [/^((npm|pnpm|yarn|bun)( run)? test|npx (vitest|jest|playwright)|vitest|jest|pytest|cargo test|go test|swift test)\b/, 'Ran the tests'],
  [/^((npm|pnpm|yarn|bun) run build|cargo build|go build|swift build|make)\b/, 'Built it'],
  [/^(ls|cat|head|tail|find|grep|rg|wc|tree|sed -n)\b/, 'Looked through the files'],
  [/^(psql|sqlite3|mysql)\b/, 'Asked the database'],
];
function commandWords(command: string): string {
  // "cd app && FOO=1 npm test" is about the tests.
  const said = command.replace(/^(cd \S+\s*(&&|;)\s*)+/, '').replace(/^([A-Z_][A-Z0-9_]*=\S+\s+)+/, '').trim();
  const known = COMMANDS.find(([re]) => re.test(said))?.[1];
  if (known) return known;
  const host = /^curl\b.*?https?:\/\/(?:[^/\s"'?@]*@)?([^/\s"'?@]+)/.exec(said)?.[1];
  if (host) return `Asked ${host}`;
  // Any other by its name alone ("Ran gh api"): what it was given can hold a key, and the run's page has it.
  const [program = 'a command', sub = ''] = said.split(/\s+/);
  return `Ran ${program.split('/').at(-1)!}${/^[a-z][a-z:-]*$/.test(sub) ? ` ${sub}` : ''}`;
}

function wordsOf(step: string): string {
  const name = /^\S+/.exec(step.trim())?.[0] ?? '';
  if (QUIET.has(name)) return '';
  const own = OWN[name.replace(/^mcp__beluga\w*__/, '')];
  if (own !== undefined) return own;
  if (name === 'Bash') return commandWords(step.trim().slice(5));
  // A search whose words weren't kept: still that it searched.
  const said = humanizeLine(step).done.replace(/ for ‘’/, '').replace(/\/(?:Users|home)\/[^/\s]+\//g, '~/')
    // An address without who signs in to it, nor what it was asked with.
    .replace(/[^/\s]+@(?=[\w.-]+)/g, '')
    .replace(/\?\S*/g, '');
  return said.length > LINE_MAX ? `${said.slice(0, LINE_MAX - 1).trimEnd()}…` : said;
}

/** The lines, in order, each once. */
export function lookedAt(steps: readonly string[]): string[] {
  const lines = steps.map((s) => redactSecrets(wordsOf(s)).trim()).filter(Boolean);
  return [...new Set(lines)].slice(0, LOOKED_MAX);
}
