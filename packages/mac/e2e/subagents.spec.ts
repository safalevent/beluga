import { mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * Sub-agents are Claude's helpers, not your worktrees: a pretend Claude Code session in the demo's
 * bob-api project starts a sub-agent in its own worktree (one the demo made under
 * .claude/worktrees). The sidebar shows it under what started it, with a robot, not as a
 * worktree; its page follows it live with its model and effort. An old sub-agent worktree with
 * nothing to tie it to isn't listed at all (it would only jump away when clicked).
 */

test.describe.configure({ mode: 'serial' });

const SID = '5a0c1d2e-3f40-4a5b-8c6d-7e8f90a1b2c3';
const AGENT = 'a3f9c1e07b2d';
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const iso = (ms: number): string => new Date(ms).toISOString();
const line = (o: unknown): string => `${JSON.stringify(o)}\n`;
const shot = async (page: Page, name: string): Promise<void> => {
  if (!process.env.SHOTS) return;
  // Screenshots only: let animations settle so the picture is still.
  await page.waitForTimeout(400);
  await page.screenshot({ path: `${process.env.SHOTS}/${name}.png` });
};

/** bob-api unfolded (projects start folded) and its "Agents" row open: the main folder's sub-agents. */
async function showAgents(page: Page): Promise<void> {
  await sidebar(page).getByText('bob-api', { exact: true }).first().click();
  const agents = sidebar(page).getByRole('group', { name: 'Sub-agents in bob-api' }).getByRole('button', { name: /^Agents/ });
  await expect(agents).toBeVisible({ timeout: 25_000 });
  if ((await agents.getAttribute('aria-expanded')) !== 'true') await agents.click();
}

let root = '';
let agentFile = '';

test.beforeEach(async ({ page }) => {
  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
});

test('a sub-agent shows under what started it, as a robot, not as a worktree', async ({ page }) => {
  // The demo's projects sit side by side; a project row's tooltip is its folder (until it has news, so take either).
  const row = sidebar(page).locator('[title$="/bob-api"], [title$="/landing"]').first();
  await expect(row).toBeVisible();
  root = path.join(path.dirname((await row.getAttribute('title'))!), 'bob-api');
  const worktree = path.join(root, '.claude', 'worktrees', `agent-${AGENT}`);
  const folder = path.join(process.env.BELUGA_CLAUDE_HOME!, 'projects', root.replace(/[^a-zA-Z0-9]/g, '-'));
  const agents = path.join(folder, SID, 'subagents');
  mkdirSync(agents, { recursive: true });
  const now = Date.now();
  writeFileSync(
    path.join(folder, `${SID}.jsonl`),
    line({ type: 'user', timestamp: iso(now - 4000), sessionId: SID, cwd: root, message: { role: 'user', content: 'Add tests for the webhook retries' } }) +
      line({ type: 'assistant', timestamp: iso(now - 3000), sessionId: SID, cwd: root, message: { role: 'assistant', model: 'claude-opus-5-5', stop_reason: 'tool_use', content: [{ type: 'tool_use', id: 'toolu_W', name: 'Agent', input: { description: 'Write the webhook tests', subagent_type: 'typescript-reviewer', run_in_background: true, isolation: 'worktree' } }] } }),
  );
  writeFileSync(path.join(agents, `agent-${AGENT}.meta.json`), JSON.stringify({ agentType: 'typescript-reviewer', description: 'Write the webhook tests', toolUseId: 'toolu_W', requestShape: 'background', model: 'sonnet', worktreePath: worktree, worktreeBranch: `agent-${AGENT}`, spawnedWithWorktree: true }));
  agentFile = path.join(agents, `agent-${AGENT}.jsonl`);
  const said = (content: unknown[], at: number) => line({ type: 'assistant', timestamp: iso(at), sessionId: SID, agentId: AGENT, isSidechain: true, cwd: worktree, effort: 'high', message: { role: 'assistant', model: 'claude-sonnet-5-5', stop_reason: 'tool_use', content, usage: { input_tokens: 10, cache_read_input_tokens: 9000, output_tokens: 50 } } });
  writeFileSync(
    agentFile,
    line({ type: 'user', timestamp: iso(now - 2500), sessionId: SID, agentId: AGENT, isSidechain: true, cwd: worktree, message: { role: 'user', content: 'Write tests for the webhook retries' } }) +
      said([{ type: 'thinking', thinking: 'The retry logic lives in src/webhooks.ts; start by reading it.' }, { type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: `${worktree}/src/webhooks.ts` } }], now - 2000),
  );

  // Under bob-api, as a sub-agent (robot, running), not among the worktrees: behind the project's
  // one "Agents" row (it started from the main folder), with projects folded until opened.
  await showAgents(page);
  const agent = sidebar(page).getByRole('button', { name: /^Sub-agent Write the webhook tests, Running/ });
  await expect(agent).toBeVisible({ timeout: 20_000 });
  await expect(sidebar(page).getByRole('button', { name: new RegExp(`^agent-${AGENT}`) })).toHaveCount(0);
  // The other agent worktree the demo has, which no conversation here started: not listed at all.
  await expect(sidebar(page).getByRole('button', { name: /^Sub-agents/ })).toHaveCount(0);
  // (Sub-agents earlier specs' conversations started may be listed under those; that worktree isn't.)
  const other = readdirSync(path.join(root, '.claude', 'worktrees')).find((n) => n.startsWith('agent-') && n !== `agent-${AGENT}`)!;
  await expect(sidebar(page).locator(`[data-subagent="${other.slice('agent-'.length)}"]`)).toHaveCount(0);
  await shot(page, 'subagents-sidebar');
});
