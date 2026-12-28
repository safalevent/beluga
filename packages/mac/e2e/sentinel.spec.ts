import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';
import { details, inPod, openOne } from './helpers.js';

/**
 * Sentinel (docs/sentinel-bots.md) on the demo's eleven sentinels: the pod, Morning brief's chat and
 * Run Now, a question answered, one that sets itself up, its Details, a run's page with its report, the merge waiting on Fix what broke, and the event
 * triggers (Uptime guard's page, the webhook's URL), then a recipe made and turned on (Nightly
 * tests, with the sentinel that runs after it fails); then numbers (§10): Stripe revenue's Numbers
 * card and its chart over time, the Keep the numbers step; then the section's three tabs
 * (Sentinels · Dashboard · Chat), the Dashboard with every kind of tile, the widgets, one asked for by description
 * making a draft sentinel, and the Sentinel chat (§12) with a delete you ask for. Screenshots
 * in light and dark go to .beluga/scratch/sentinel-*.png.
 */

const shots = path.join(import.meta.dirname, '..', '..', '..', '.beluga', 'scratch');
const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const main = (page: Page) => page.locator('main');

async function shoot(page: Page, name: string): Promise<void> {
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // Charts draw in for a moment (recharts' animation): the picture waits for them.
    await page.waitForTimeout((await page.locator('.recharts-surface').count()) ? 1600 : 150);
    await page.screenshot({ path: path.join(shots, `sentinel-${name}-${scheme}.png`) });
  }
  await page.emulateMedia({ colorScheme: 'light' });
}

/** Unfold what starts it: the pipeline's first node. */
const openWhen = (page: Page) => main(page).getByRole('button', { name: 'Change when it runs' }).click();
const showDashboards = (page: Page) => main(page).getByRole('tablist', { name: 'Show', exact: true }).getByRole('tab', { name: 'Dashboards' }).click();

async function openList(page: Page): Promise<void> {
  await page.goto('/');
  await sidebar(page).getByRole('group', { name: 'Places' }).getByRole('button', { name: /^Pod/ }).click();
  // It opens on the dashboards; the list is the other view.
  await main(page).getByRole('tablist', { name: 'Show', exact: true }).getByRole('tab', { name: 'Whales' }).click();
  await expect(main(page).locator('[data-sentinel]').first()).toBeVisible({ timeout: 20_000 });
}

test.describe.configure({ mode: 'serial' });

test('the pod shows the demo’s sentinels, who waits for you first, each with its last words', async ({ page }) => {
  await openList(page);
  const all = main(page).locator('[data-sentinel]');
  await expect(all).toHaveCount(11);
  await expect(inPod(page, 'Morning brief')).toContainText('3 commits landed');
  const waiting = main(page).getByRole('list', { name: 'Needs you' });
  await expect(waiting.locator('[data-need="failing"]')).toContainText('Resume');
  await expect(waiting.locator('[data-need="merge"]')).toContainText('Merge');
  await expect(waiting.locator('[data-need="ask"]').filter({ hasText: 'after each deploy?' })).toContainText('Yes, Watch Deploys');
  // The sidebar says the same: what each asks, and one open with its answers; another opens in place.
  const side = sidebar(page).getByRole('list', { name: 'Needs you' });
  await expect(side.getByRole('listitem')).toHaveCount(4);
  await expect(side.getByRole('button', { name: 'Merge', exact: true })).toBeVisible();
  await expect(side.getByRole('button', { name: 'Draft the Note' })).not.toBeInViewport();
  await side.locator('[data-need="ask"]').filter({ hasText: 'write to that customer?' }).getByRole('button', { name: /^Answer / }).click();
  await expect(side.getByRole('button', { name: 'Draft the Note' })).toBeInViewport();
  // The demo's run going now says what it does.
  await expect(inPod(page, 'Watch the web')).toContainText('Turn it into tasks…');
  const find = main(page).getByRole('textbox', { name: 'Find a whale' });
  await find.fill('nightly');
  await expect(all).toHaveCount(1);
  // By what you call it too.
  const name = (await inPod(page, 'Nightly tests').getAttribute('aria-label'))!.split(':')[0]!;
  await find.fill(name);
  await expect(all).toHaveCount(1);
  await find.fill('');
  await expect(all).toHaveCount(11);
  await shoot(page, 'list');
});

test('a sentinel opens on its chat; it is renamed, answers, and Run Now brings back what it found', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Morning brief');
  const name = main(page).getByRole('textbox', { name: 'Name', exact: true });
  const said = main(page).locator('[data-bot-message="run"]');
  await expect(said.last()).toContainText('3 commits landed');
  await name.fill('Quillfin');
  await name.press('Enter');
  await expect(sidebar(page).locator('[data-sentinel-row]').filter({ hasText: 'Quillfin' })).toHaveAttribute('title', /Morning brief/);
  await shoot(page, 'page');
  const box = main(page).getByRole('textbox', { name: /Message/ }).last();
  await box.fill('What did you find last?');
  await box.press('Enter');
  await expect(main(page).getByText(/^Last time .* I found this: 3 commits landed/)).toBeVisible({ timeout: 20_000 });
  const before = await said.count();
  await main(page).getByRole('button', { name: 'Run Now' }).click();
  await expect(said).toHaveCount(before + 1, { timeout: 20_000 });
});

test('a question it asked: answered with a tap, it goes on from there', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Uptime guard');
  const ask = main(page).locator('[data-bot-message="ask"]');
  await expect(ask).toContainText('Shall I watch it closely');
  await shoot(page, 'asks');
  await ask.getByRole('button', { name: 'No, Leave It' }).click();
  await expect(ask.getByRole('button')).toHaveCount(0);
  await expect(main(page).getByText('No, Leave It', { exact: true })).toBeVisible();
  await expect(main(page).getByText('All right, I’ll leave it as it is.')).toBeVisible({ timeout: 20_000 });
});

test('it thinks when asked, in the background: what comes of it is in its chat, with the thought over it', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Morning brief');
  await main(page).getByRole('button', { name: 'Details', exact: true }).click();
  const mind = main(page).getByRole('region', { name: 'On my mind' });
  await expect(mind).toContainText('See if the review they put off is done');
  await mind.getByRole('button', { name: 'Think Now' }).click();
  const said = main(page).locator('[data-bot-message="note"]').last();
  await expect(said).toContainText('Two reviews wait since yesterday', { timeout: 20_000 });
  await expect(said).toContainText('The webhook one is small');
  await expect(mind.getByRole('list', { name: 'What I thought lately' })).toContainText('I told you');
  // Where it stops and comes to you, and how: each is a click on the thing itself.
  const reach = main(page).getByRole('radiogroup', { name: 'How far I go by myself' });
  await reach.getByRole('radio', { name: /open a pull request/ }).click();
  await expect(reach.getByRole('radio', { name: /open a pull request/ })).toBeChecked();
  const phone = main(page).getByRole('switch', { name: 'A notification on your phone' });
  await phone.click();
  await expect(phone).not.toBeChecked();
  await reach.getByRole('radio', { name: /The rest is yours/ }).click();
  await main(page).getByTestId('sentinel-inside').getByRole('button', { name: 'Close Details' }).click();
});

test('Details: Steps, Limits and Runs, beside the chat', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Morning brief');
  await details(page, 'Steps');
  await expect(main(page).getByTestId('sentinel-sentence')).toHaveText('Every day at 7:00');
  const steps = main(page).getByRole('region', { name: 'Steps' });
  await expect(steps.getByRole('textbox', { name: 'Step 1’s name' })).toHaveValue('Read what changed');
  // A step unfolds its fields: the presets over the prompt.
  await steps.getByRole('button', { name: 'Show its fields' }).first().click();
  await expect(steps.getByRole('button', { name: 'Write a brief of what changed' })).toBeVisible();
  await details(page, 'Limits');
  await expect(main(page).getByRole('region', { name: 'Limits' })).toContainText('Your agent can look and tell you');
  await details(page, 'Runs');
  // A week of runs, as seeded, and the one from the test before.
  await expect(main(page).getByRole('region', { name: 'History' }).locator('[data-run]')).toHaveCount(8);
  await shoot(page, 'details');
});

test('a run’s page: the line, the steps, the report', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Morning brief');
  await details(page, 'Runs');
  await main(page).getByRole('region', { name: 'History' }).locator('[data-run]').filter({ hasText: 'schedule' }).filter({ has: page.getByRole('img', { name: 'Done' }) }).first().click();
  await expect(main(page).locator('[data-run-page]')).toBeVisible();
  await expect(main(page).getByText(/^Morning brief · ran by schedule · .+ · .+ s$/)).toBeVisible();
  await expect(main(page).getByRole('region', { name: 'Report' })).toBeVisible();
  await main(page).getByRole('button', { name: 'Show output' }).first().click();
  // Its Claude's session, watched right in the run (BLG-330).
  await main(page).getByRole('button', { name: 'The agent’s session' }).click();
  const session = main(page).locator('[data-run-session]');
  await expect(session).toContainText('3 commits landed');
  await expect(session.getByRole('button', { name: 'Open the Chat' })).toBeVisible();
  await shoot(page, 'run');
});

test('a run that waits for you: Merge', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Fix what broke');
  await details(page, 'Runs');
  await main(page).getByRole('region', { name: 'History' }).locator('[data-run]').filter({ has: page.getByRole('img', { name: 'Needs you' }) }).first().click();
  const decide = main(page).getByTestId('sentinel-decide');
  await expect(decide).toContainText('Pull request #53 waits for you');
  await shoot(page, 'merge');
  await decide.getByRole('button', { name: 'Merge' }).click();
  await expect(main(page).getByRole('heading', { name: 'Merged #53' })).toBeVisible();
  await expect(decide).toHaveCount(0);
  await shoot(page, 'merge-done');
});

test('phase 2’s steps on a page: a service with its preset, and a merge that asks before it stops asking', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Watch the web');
  await details(page, 'Steps');
  const steps = main(page).getByRole('region', { name: 'Steps' });
  await expect(steps.locator('[data-step="http"]')).toContainText('Groqbot: POST api.groqbot.example');
  await steps.locator('[data-step="http"]').getByRole('button', { name: 'Show its fields' }).click();
  await expect(steps.getByRole('textbox', { name: 'URL' })).toHaveValue('https://api.groqbot.example/search');
  await expect(steps.getByRole('textbox', { name: 'Header 1’s value' })).toHaveValue('Bearer $GROQBOT_KEY');
  await expect(steps).toContainText('$VAR from Settings › Environment; headers never show in reports');
  await shoot(page, 'http-step');

  await openList(page);
  await openOne(page, 'Fix what broke');
  await details(page, 'Limits');
  await expect(main(page).getByRole('region', { name: 'Limits' })).toContainText('merge when the checks pass and you’ve approved');
  await details(page, 'Steps');
  const merge = main(page).getByRole('region', { name: 'Steps' }).locator('[data-step="merge"]');
  await merge.getByRole('button', { name: 'Show its fields' }).click();
  await merge.getByRole('checkbox', { name: /Ask me before merging/ }).click();
  const alert = page.getByRole('alertdialog').or(page.getByRole('dialog', { name: 'Merge without asking?' }));
  await expect(alert).toContainText('Merge without asking?');
  await alert.getByRole('button', { name: 'Merge Without Asking' }).click();
  await expect(merge).toContainText('Merges by itself when the checks pass');
  await details(page, 'Limits');
  await expect(main(page).getByRole('region', { name: 'Limits' })).toContainText('merge by itself when the checks pass');
});

test('tell a new one what to do: it is there at once, sets itself up in its chat, and sleeps until you turn it on', async ({ page }) => {
  await openList(page);
  await main(page).getByRole('listitem', { name: 'New Whale' }).click();
  const box = main(page).getByRole('textbox', { name: 'What should a new whale do?' });
  await box.fill('Every weekday at 8, read yesterday’s commits and open issues, write me a brief, and make tasks for anything urgent');
  await box.press('Enter');
  await expect(main(page).locator('[data-sentinel-page]')).toBeVisible();
  await expect(main(page).getByText(/^Got it\. Every weekday at 8:00 I’ll look/)).toBeVisible({ timeout: 30_000 });
  await expect(main(page).getByRole('textbox', { name: 'What it does' })).toHaveValue('Read yesterday’s commits');
  const asleep = main(page).getByTestId('sentinel-asleep');
  await expect(asleep).toContainText('Every weekday at 8:00');
  await expect(asleep).toContainText('Nothing runs until you turn');
  await shoot(page, 'new-one');
  await details(page, 'Steps');
  await expect(main(page).getByTestId('sentinel-sentence')).toHaveText('Every weekday at 8:00');
  await asleep.getByRole('button', { name: 'Turn On' }).click();
  await expect(asleep).toHaveCount(0);
});

test('New Whale: the next one is among the others; you change it as you like, and what you say is its first job', async ({ page }) => {
  await openList(page);
  await main(page).getByRole('listitem', { name: 'New Whale' }).click();
  const making = main(page).getByTestId('sentinel-new');
  // You can write at once; nothing has to be picked.
  await expect(making.getByRole('textbox', { name: 'What should a new whale do?' })).toBeFocused();
  const name = making.getByRole('textbox', { name: 'What you call it' });
  const first = await name.inputValue();
  expect(first.split(' ')).toHaveLength(2);
  await making.getByRole('button', { name: 'Someone Else' }).click();
  await expect(name).not.toHaveValue(first);
  const animal = making.getByRole('img');
  const before = (await animal.getAttribute('aria-label'))!;
  await making.getByRole('button', { name: 'The next animal' }).click();
  await expect(animal).not.toHaveAccessibleName(before);
  const now = (await animal.getAttribute('aria-label'))!;
  await making.getByRole('radio', { name: 'butter' }).click();
  await making.getByRole('button', { name: /^Personality/ }).click();
  await page.getByRole('radiogroup', { name: 'Personality' }).getByRole('radio', { name: 'Dry' }).click();
  await page.keyboard.press('Escape');
  await expect(making).toContainText('I keep a straight face.');
  await name.fill('Quiet Quill');
  await shoot(page, 'new-look');
  // An idea is written in the box, not sent; it says when it hears.
  await making.getByRole('button', { name: 'Watches my site' }).click();
  await expect(making.getByRole('status')).toContainText('When my website stops answering');
  await shoot(page, 'new-page');
  await making.getByRole('textbox', { name: 'What should a new whale do?' }).fill('Every Monday, sum up the week in bob-api');
  await expect(making.getByRole('status')).toContainText('Every Monday');
  // The project is in the words: nobody is asked for it.
  await expect(making.getByRole('status')).toContainText('in bob-api');
  await making.getByRole('button', { name: 'Send' }).click();
  // It builds itself in its own chat, as the one you made it.
  await expect(main(page).getByRole('textbox', { name: 'Name', exact: true })).toHaveValue('Quiet Quill');
  await expect(main(page).getByText(/^Got it\./)).toBeVisible({ timeout: 30_000 });
  await main(page).getByRole('button', { name: 'Change who Quiet Quill is' }).click();
  const look = page.getByRole('dialog', { name: /^Who .+ is$/ });
  await expect(look.getByRole('radio', { name: now, exact: true })).toBeChecked();
  await expect(look.getByRole('radio', { name: 'butter' })).toBeChecked();
  await page.keyboard.press('Escape');
});

test('How I Did It unfolds under what it said; a failure says what happened and why; a correction starts in the message box', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Morning brief');
  // Only the newest report is open; one from before is a line that opens.
  await main(page).getByRole('button', { name: /^Nightly tests failed again; a fix is in review/ }).click();
  await main(page).getByRole('button', { name: 'How I Did It' }).first().click();
  const how = main(page).locator('[data-how]');
  await expect(how).toContainText('It was time: every day at 7:00');
  await expect(how).toContainText('Looked at the pull requests');
  await how.getByRole('button', { name: 'That’s Not Right' }).click();
  await expect(main(page).getByRole('textbox', { name: /Message/ })).toHaveValue(/^What you told me at .+ isn’t right: $/);
  await how.getByRole('button', { name: 'Every Detail' }).click();
  await expect(main(page).getByRole('region', { name: 'Steps' })).toBeVisible();
  await openList(page);
  await openOne(page, 'Nightly tests');
  await main(page).getByTitle('How I got there').click();
  await expect(how).toContainText('Expected 1 charge, got 2');
  await expect(how).toContainText('I looked into it');
  await expect(how.getByRole('button', { name: 'Try Again' })).toBeVisible();
});

test('an event trigger: Uptime guard’s page, its events, and the down-then-back runs', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Uptime guard');
  await details(page, 'Steps');
  await expect(main(page).getByTestId('sentinel-sentence')).toHaveText('When landing.example.com stops answering (checked every 5 minutes), and when it’s back');
  const when = main(page).getByRole('region', { name: 'When' });
  await openWhen(page);
  await expect(when.getByRole('textbox', { name: 'Address to check' })).toHaveValue('https://landing.example.com');
  await expect(when).toContainText('Two misses in a row start a run');
  await shoot(page, 'uptime');
  // Another kind shows its events as cards: GitHub's five.
  await when.getByRole('combobox', { name: 'What starts it' }).click();
  await page.getByRole('option', { name: /When something happens on GitHub/ }).click();
  const cards = when.getByRole('radiogroup', { name: 'What starts it' });
  await expect(cards.getByRole('radio')).toHaveCount(5);
  await expect(cards.getByRole('radio', { name: /A workflow fails/ })).toHaveAttribute('aria-checked', 'true');
  await cards.getByRole('radio', { name: /An issue gets a label/ }).click();
  await expect(main(page).getByTestId('sentinel-sentence')).toHaveText('When an issue gets a label on GitHub');
  await expect(when.getByRole('textbox', { name: 'Label' })).toBeVisible();
  await shoot(page, 'events');
  // Back as it was (the demo stays tidy for the next test).
  await when.getByRole('combobox', { name: 'What starts it' }).click();
  await page.getByRole('option', { name: /When a site stops answering/ }).click();
  await expect(main(page).getByTestId('sentinel-sentence')).toHaveText(/^When example\.com stops answering/);
  await details(page, 'Runs');
  const history = main(page).getByRole('region', { name: 'History' });
  await expect(history.locator('[data-run]')).toHaveCount(2);
  await expect(history.locator('[data-run]').nth(1)).toContainText('landing.example.com stopped answering (503)');
});

test('a webhook: the steps to connect it, with its URL and secret to copy; Rotate Secret asks first', async ({ page }) => {
  await openList(page);
  await openOne(page, 'GitHub pushes');
  await details(page, 'Steps');
  await expect(main(page).getByTestId('sentinel-sentence')).toHaveText('When GitHub posts to its URL');
  const when = main(page).getByRole('region', { name: 'When' });
  await openWhen(page);
  const url = when.getByTestId('webhook-url');
  await expect(url).toHaveValue(/^https:\/\/quiet-harbor-demo\.trycloudflare\.com\/hook\/sn_[0-9a-f]+\/[0-9a-f]{64}$/, { timeout: 15_000 });
  const before = await url.inputValue();
  await expect(when.getByRole('button', { name: 'Copy', exact: true })).toBeEnabled();
  await expect(when.getByRole('button', { name: 'Copy Secret' })).toBeVisible();
  await expect(when.getByRole('list', { name: 'How to connect it' }).getByRole('listitem')).toHaveCount(3);
  await expect(when.getByText(/^The last one came /)).toBeVisible();
  await shoot(page, 'webhook');
  await when.getByRole('button', { name: 'Rotate Secret…' }).click();
  const confirm = page.getByRole('alertdialog').or(page.getByRole('dialog', { name: /A new secret/ }));
  await expect(confirm).toContainText('the old ones stop working at once');
  await confirm.getByRole('button', { name: 'Rotate Secret' }).click();
  await expect(url).not.toHaveValue(before);
  await expect(url).toHaveValue(/\/[0-9a-f]{64}$/);
});

test('a sentinel’s Numbers: tiles with their change, compare, a chart over time whose point opens its run', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Stripe revenue');
  await details(page, 'Memory');
  const numbers = main(page).getByTestId('sentinel-numbers');
  await expect(numbers.getByRole('listitem')).toHaveCount(3);
  const revenue = numbers.locator('[data-metric="revenue"]');
  await expect(revenue).toContainText('$3,412');
  await expect(revenue).toContainText('+$232 +7.3%');
  await expect(revenue.locator('[data-tone="good"]')).toBeVisible();
  // Fewer failed payments is good: down from 3 to 1 shows green.
  await expect(numbers.locator('[data-metric="failed-payments"] [data-tone="good"]')).toContainText('−2');
  await numbers.getByRole('tab', { name: 'Last week' }).click();
  await expect(revenue).toContainText('+$602 +21.4%');
  await expect(revenue).toContainText('vs last week');
  await numbers.getByRole('tab', { name: 'Previous' }).click();
  await revenue.getByRole('button').click();
  const chart = numbers.getByTestId('sentinel-number-chart');
  await expect(chart).toContainText('Revenue over time');
  await expect(chart).toContainText('8 points');
  await expect(chart.locator('.recharts-surface')).toBeVisible();
  await numbers.scrollIntoViewIfNeeded();
  await chart.scrollIntoViewIfNeeded();
  await shoot(page, 'numbers');
  // A point opens its run.
  const box = (await chart.locator('.recharts-surface').boundingBox())!;
  await page.mouse.move(box.x + box.width - 30, box.y + box.height / 2, { steps: 4 });
  await expect(chart.locator('.recharts-tooltip-wrapper')).toContainText('$3,412');
  await page.mouse.click(box.x + box.width - 30, box.y + box.height / 2);
  await expect(main(page).locator('[data-run-page]')).toBeVisible();
  await expect(main(page).getByText(/^Stripe revenue · ran by schedule/)).toBeVisible();
});

test('Kept data: every number’s whole history to look at and export, and the files its runs kept, opened in Beluga (BLG-392)', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Stripe revenue');
  await details(page, 'Memory');
  const kept = main(page).getByTestId('sentinel-data');
  await kept.scrollIntoViewIfNeeded();
  const revenue = kept.locator('[data-metric="revenue"]');
  await expect(revenue).toContainText('Revenue');
  await expect(revenue).toContainText('8 runs');
  await shoot(page, 'kept-data');
  await revenue.click();
  const sheet = page.getByRole('dialog', { name: 'Revenue' });
  await expect(sheet).toContainText('8 runs, since');
  await expect(sheet.getByRole('columnheader', { name: 'Kept' })).toBeVisible();
  await expect(sheet.getByRole('cell', { name: '$3,412' }).or(sheet.getByRole('cell', { name: '3,412' })).first()).toBeVisible();
  await expect(sheet.getByRole('button', { name: 'Export CSV' })).toBeEnabled();
  await expect(sheet.getByRole('button', { name: 'Show in Finder' })).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots, 'kept-data-history.png') });
  await sheet.getByRole('button', { name: 'Close' }).click();
  // A run's file: its steps' outputs, opened in the viewer (redacted, as everywhere).
  const run = kept.locator('[data-run]').first();
  await run.getByRole('button').nth(1).click();
  const file = page.getByRole('dialog');
  await expect(file.getByRole('button', { name: 'Show in Finder' })).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots, 'kept-data-file.png') });
  await file.getByRole('button', { name: 'Close' }).click();
  // Last job run's documents are its runs' files too.
  await openList(page);
  await openOne(page, 'Last job run');
  await details(page, 'Memory');
  const jobs = main(page).getByTestId('sentinel-data');
  await jobs.getByRole('button', { name: 'deploy landing.html' }).click();
  await expect(page.getByRole('dialog', { name: 'deploy landing.html' }).frameLocator('iframe').getByRole('heading', { name: 'deploy landing' })).toBeVisible();
});

test('Keep the numbers on a page: what it reads, each number with where it is, its unit and which way is good', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Site speed');
  await details(page, 'Steps');
  const steps = main(page).getByRole('region', { name: 'Steps' });
  const measure = steps.locator('[data-step="measure"]');
  await expect(measure).toContainText('Keep the numbers · Keeps Home page from the step before');
  await measure.getByRole('button', { name: 'Show its fields' }).click();
  await expect(measure.getByRole('combobox', { name: 'What it reads' })).toContainText('The step before');
  await expect(measure.getByRole('textbox', { name: 'Number 1’s label' })).toHaveValue('Home page');
  await expect(measure.getByRole('combobox', { name: 'Number 1’s unit' })).toContainText('Milliseconds');
  await expect(measure.getByRole('combobox', { name: 'Which way number 1 is good' })).toContainText('Down is good');
  await details(page, 'Memory');
  // Its numbers: about 380 ms, a load time where down is good.
  await expect(main(page).getByTestId('sentinel-numbers').locator('[data-metric="home"]')).toContainText(/\d{3} ms/);
  await shoot(page, 'measure-step');
});

test('the pod chat is a page of its own; the old Dashboard link still lands on the dashboards', async ({ page }) => {
  await openList(page);
  await expect(main(page).locator('[data-dashboard]')).toHaveCount(0);
  await askSentinel(page);
  await expect(main(page).locator('[data-sentinel-chat]')).toBeVisible();
  await expect(main(page).locator('[data-sentinel]')).toHaveCount(0);
  // The sidebar's place stays selected with the chat open.
  await expect(sidebar(page).getByRole('group', { name: 'Places' }).getByRole('button', { name: /^Pod/ })).toHaveAttribute('aria-current', /.+/);
  await page.getByTitle('All Whales').click();
  await expect(main(page).locator('[data-sentinel-chat]')).toHaveCount(0);
  await expect(main(page).locator('[data-sentinel]').first()).toBeVisible();
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('Go to Dashboard');
  await page.keyboard.press('Enter');
  await expect(main(page).getByRole('region', { name: 'Dashboard' })).toBeVisible();
});

/** ⌘K › Go to Pod Chat: the chat about all of them. */
async function askSentinel(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+k');
  await page.keyboard.type('Go to Pod Chat');
  await page.keyboard.press('Enter');
}

/** The board picker's menu (named by its button, "Dashboard: Overview"). */
const boardsMenu = (page: Page) => page.getByRole('menu', { name: /^Dashboard: / });

/** Open the dashboard picker (the page may still be settling as the demo's runs land: try again until it's open). */
async function openBoards(page: Page): Promise<void> {
  if (!(await main(page).locator('[data-dashboard]').isVisible())) await showDashboards(page);
  await expect(async () => {
    if (!(await boardsMenu(page).isVisible())) await main(page).getByRole('button', { name: /^Dashboard: / }).click();
    await expect(boardsMenu(page)).toBeVisible({ timeout: 1_000 });
  }).toPass({ timeout: 15_000 });
}

/** Show another dashboard (the picker). */
async function pickBoard(page: Page, name: string): Promise<void> {
  await openBoards(page);
  await boardsMenu(page).getByText(name, { exact: true }).click();
  await expect(main(page).getByRole('button', { name: `Dashboard: ${name}` })).toBeVisible();
}

test('the Dashboard: a picture for each question (numbers, a goal, lines, bars, a ring, days, who runs next), compare, a typed table, Refresh', async ({ page }) => {
  await openList(page);
  await showDashboards(page);
  const board = main(page).locator('[data-dashboard]');
  await expect(board).toBeVisible({ timeout: 20_000 });
  await expect(main(page).getByRole('button', { name: 'Dashboard: Overview' })).toBeVisible();
  await openBoards(page);
  await expect(boardsMenu(page)).toContainText('Revenue');
  await expect(boardsMenu(page)).toContainText('Ops');
  await page.keyboard.press('Escape');
  for (const kind of ['number', 'goal', 'series', 'status', 'next', 'share', 'rank', 'days', 'says', 'divider']) await expect(board.locator(`[data-kind="${kind}"]`).first()).toBeVisible();
  await expect(board.locator('[data-kind="number"]').first()).toContainText('$3,412');
  // A series over time and a kept array (signups by day, as bars).
  await expect(board.locator('[data-kind="series"]')).toHaveCount(2);
  await expect(board.locator('[data-kind="series"]').nth(1)).toContainText('Signups by day');
  await expect(board.locator('[data-kind="series"]').nth(1).getByRole('img', { name: /^Sat|: \d/ })).toBeVisible();
  // No raw answers here: they are in the chat of who fetched them.
  await expect(board.locator('[data-kind="output"]')).toHaveCount(0);
  await expect(board.locator('[data-kind="goal"]')).toContainText('85%');
  await expect(board.locator('[data-kind="next"]')).toContainText('Morning brief');
  // Its last words: what its run found, or what it thought of by itself since.
  await expect(board.locator('[data-kind="says"]')).toContainText(/3 commits landed|Two pull requests wait/);
  await shoot(page, 'dashboard');
  await main(page).getByRole('button', { name: /^Compare: / }).click();
  await page.getByRole('menu', { name: /^Compare: / }).getByText('vs last week').click();
  await expect(board.locator('[data-kind="number"]').first().locator('[title$="vs last week"]')).toBeVisible();
  await main(page).getByRole('button', { name: /^Compare: / }).click();
  await page.getByRole('menu', { name: /^Compare: / }).getByText('vs the run before').click();
  // Refresh runs who fills it, one at a time.
  await main(page).getByRole('button', { name: 'Refresh' }).click();
  await expect(main(page).getByTestId('dashboard-fetching')).toContainText(/Fetching… \d of \d/);
  await expect(main(page).getByTestId('dashboard-fetching')).toHaveCount(0, { timeout: 40_000 });
  await pickBoard(page, 'Ops');
  await expect(board.locator('[data-tile]')).toHaveCount(5);
  // Last job run is paused: its table says so, quietly, and still shows its rows.
  const jobs = board.locator('[data-kind="table"]');
  await expect(jobs).toHaveAttribute('data-state', 'paused');
  await expect(jobs).toContainText('deploy landing');
  // Its columns as typed (BLG-381): headings from their labels, a person, a badge, a bar, a log that opens.
  await expect(jobs.getByRole('columnheader', { name: 'Finished' })).toBeVisible();
  await expect(jobs.getByText('Lena', { exact: true })).toBeVisible();
  await expect(jobs.locator('[title="62%"]')).toBeVisible();
  await jobs.scrollIntoViewIfNeeded();
  await page.screenshot({ path: path.join(shots, 'dashboard-typed-table.png') });
  await jobs.getByRole('button', { name: 'Open log' }).first().click();
  const log = page.getByRole('dialog', { name: 'deploy landing.html' });
  await expect(log.frameLocator('iframe').getByRole('heading', { name: 'deploy landing' })).toBeVisible();
  await expect(log.getByRole('button', { name: 'Open in Default App' })).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots, 'dashboard-document.png') });
  await log.getByRole('button', { name: 'Close' }).click();
  await expect(log).toBeHidden();
  // A kind Beluga can't show says what it is, and offers its app and Finder.
  await jobs.getByRole('button', { name: 'nightly tests.zip' }).click();
  const zip = page.getByRole('dialog', { name: 'nightly tests.zip' });
  await expect(zip).toContainText('ZIP archive');
  await expect(zip).toContainText('Beluga can’t show a ZIP archive here');
  await expect(zip.getByRole('button', { name: 'Show in Finder' })).toBeVisible();
  await expect(zip.getByRole('button', { name: 'Open in Default App' })).toBeVisible();
  await page.waitForTimeout(400);
  await page.screenshot({ path: path.join(shots, 'dashboard-document-info.png') });
  await zip.getByRole('button', { name: 'Close' }).click();
  await expect(zip).toBeHidden();
});

test('Rename… on a number tile: its label turns into a field, and Enter keeps the new title', async ({ page }) => {
  await openList(page);
  await showDashboards(page);
  const board = main(page).locator('[data-dashboard]');
  await expect(board).toBeVisible({ timeout: 20_000 });
  const tile = board.locator('[data-kind="number"]').first();
  const id = await tile.getAttribute('data-tile');
  const same = board.locator(`[data-tile="${id}"]`);
  await tile.hover();
  await tile.getByRole('button', { name: /^More for / }).click();
  await page.getByRole('menuitem', { name: 'More', exact: true }).focus();
  await page.keyboard.press('ArrowRight');
  await page.getByRole('menuitem', { name: 'Rename…' }).focus();
  await page.keyboard.press('Enter');
  const field = same.getByRole('textbox', { name: 'Tile title' });
  await expect(field).toBeFocused();
  await field.fill('Money in');
  await page.keyboard.press('Enter');
  await expect(field).toHaveCount(0);
  await expect(same).toContainText('Money in');
  await shoot(page, 'dashboard-renamed');
});

test('a tile goes anywhere on the grid, like a home screen: dropped with an empty row above it, it stays there', async ({ page }) => {
  await openList(page);
  await showDashboards(page);
  const board = main(page).locator('[data-dashboard]');
  await pickBoard(page, 'Ops');
  await expect(board.locator('[data-tile]')).toHaveCount(5);
  const grid = board.getByRole('list', { name: /’s tiles$/ });
  const tile = board.locator('[data-kind="number"]').first();
  const id = (await tile.getAttribute('data-tile'))!;
  const same = board.locator(`[data-tile="${id}"]`);
  await same.scrollIntoViewIfNeeded();
  // The far-right column, two rows below the last: an empty row is left above it.
  const g = (await grid.boundingBox())!;
  const t = (await same.boundingBox())!;
  const step = (g.width + 10) / 6;
  const width = Math.round((t.width + 10) / step);
  const to = { x: g.x + step * (6 - width) + 20, y: g.y + g.height + 116 + 10 + 20 };
  await grid.screenshot({ path: path.join(shots, 'sentinel-dashboard-unplaced.png') });
  await page.mouse.move(t.x + 20, t.y + 20);
  await page.mouse.down();
  await page.mouse.move(t.x + 40, t.y + 40, { steps: 3 });
  await page.mouse.move(to.x, to.y, { steps: 12 });
  // While it's lifted, only where it lands shows: the grid's empty cells stay unseen.
  await expect(grid.locator(':scope > [aria-hidden="true"]').first()).toHaveCSS('background-color', 'rgba(0, 0, 0, 0)');
  // Its own place shows where it lands; what follows the pointer is a copy, outside the board.
  await expect(same).toHaveAttribute('data-lifted', 'true');
  // The window, not the grid: for a picture of something taller than the window, Playwright makes the window 1 × 1
  // for a moment, which is the phone layout: the page is drawn again and the drag is gone.
  await page.screenshot({ path: path.join(shots, 'sentinel-dashboard-snapping.png') });
  await page.mouse.up();
  await expect(same).toHaveCSS('grid-column-start', String(7 - width));
  await expect(async () => {
    const b = (await same.boundingBox())!;
    const now = (await grid.boundingBox())!;
    expect(b.x + b.width).toBeGreaterThan(now.x + now.width - 4);
    // An empty row between it and the tiles above (measured from the board's top: the pane may have scrolled).
    expect(b.y - now.y).toBeGreaterThan(g.height + 100);
  }).toPass();
  await page.mouse.move(0, 0);
  await grid.screenshot({ path: path.join(shots, 'sentinel-dashboard-snapped.png') });
  await shoot(page, 'dashboard-placed');
});

test('Widgets: say what you want and one is set up for it, or pick what a sentinel offers, in a shape', async ({ page }) => {
  await openList(page);
  await showDashboards(page);
  const board = main(page).locator('[data-dashboard]');
  await pickBoard(page, 'Ops');
  await expect(board.locator('[data-tile]')).toHaveCount(5);
  await main(page).getByRole('button', { name: 'Add a widget here' }).click();
  const gallery = page.getByTestId('widget-gallery');
  await gallery.getByRole('textbox', { name: 'What should it show?' }).fill('the open PR count');
  await shoot(page, 'widgets-describe');
  await gallery.getByRole('button', { name: 'Ask for It' }).click();
  // Nothing kept it: Claude set up a draft that fetches it, and the tile says so until it's on.
  const draft = main(page).getByTestId('dashboard-draft');
  await expect(draft).toContainText('Open pull requests', { timeout: 30_000 });
  await expect(draft).toContainText('nothing runs until you turn it on');
  await expect(board.locator('[data-tile]')).toHaveCount(6);
  await expect(board.locator('[data-tile]').last()).toHaveAttribute('data-state', 'draft');
  await expect(board.locator('[data-tile]').last()).toContainText('draft: turn it on');
  await expect(main(page).getByTestId('dashboard-ask')).toContainText('set up');
  await shoot(page, 'add-tile-draft');
  // Review opens the draft: paused, with its steps; nothing ran.
  await draft.getByRole('button', { name: 'Review' }).click();
  await expect(main(page).getByRole('textbox', { name: 'What it does' })).toHaveValue('Open pull requests');
  await details(page, 'Steps');
  await expect(main(page).getByRole('region', { name: 'Steps' }).locator('[data-step="measure"]')).toBeVisible();
  await expect(main(page).getByRole('button', { name: 'Turn On' }).first()).toBeVisible();
  // Its sentinels offer theirs: pick whose, the shape, and it is on the board (a click, or dragged to a spot).
  await openList(page);
  await pickBoard(page, 'Ops');
  await main(page).getByRole('button', { name: 'Add Widgets' }).click();
  await gallery.locator('[role="tab"][title$="Signups by day"]').click();
  const offer = gallery.locator('[data-offer]').first();
  await offer.getByRole('radio', { name: 'Large' }).click();
  await expect(offer.locator('[data-bars] rect').first()).toBeAttached();
  await shoot(page, 'widgets-pick');
  await offer.getByRole('button', { name: /^Add Signups by day/ }).click();
  await expect(board.locator('[data-tile]')).toHaveCount(7);
  await expect(offer).toContainText('On this board');
  await page.keyboard.press('Escape');
  await expect(gallery).toHaveCount(0);
});

test('the Sentinel chat: its own conversation about all of Sentinel; a delete you ask for is done; Clear and New Chat', async ({ page }) => {
  await openList(page);
  const chat = main(page).locator('[data-sentinel-chat]');
  await askSentinel(page);
  await expect(chat).toBeVisible();
  // The demo's short exchange.
  await expect(chat).toContainText('What did my whales find this week?');
  await expect(chat).toContainText('Site speed slowed');
  await shoot(page, 'chat');
  // Quiet: it isn't one of the sidebar's chats, nor in Unread.
  await expect(sidebar(page)).not.toContainText('What did my whales find');
  // Ask it to delete a sentinel: your own agent does what you said, with no card (a friend's or an outside agent's asks).
  const box = chat.getByRole('textbox').last();
  await box.fill('Delete the Site speed whale');
  await box.press('Enter');
  await expect(chat).toContainText('Deleted “Site speed”.', { timeout: 30_000 });
  await expect(chat.getByRole('alertdialog', { name: 'Approval needed' })).toHaveCount(0);
  // It's gone from the sidebar beside the chat too.
  await expect(sidebar(page).locator('[data-sentinel-row][title*="Site speed"]')).toHaveCount(0);
  // Clear empties it (the chat stays); New Chat makes another beside it, the picker goes between them.
  await chat.getByRole('button', { name: 'More for this chat' }).click();
  await page.getByRole('menuitem', { name: /^Clear/ }).click();
  // Empty again, it offers what to ask.
  await expect(chat.getByRole('button', { name: 'What needs me first?' })).toBeVisible();
  await shoot(page, 'chat-empty');
  await chat.getByRole('textbox').last().fill('What did you find?');
  await chat.getByRole('textbox').last().press('Enter');
  await chat.getByRole('button', { name: 'New Chat', exact: true }).click();
  await expect(main(page).locator('[data-sentinel-chat]')).not.toHaveAttribute('data-sentinel-chat', 'main');
  await expect(main(page).getByRole('button', { name: /^Chat: / })).toBeVisible();
});

test('a schedule every few minutes: Through the day’s Every menu, on the clock, with a word about the plan', async ({ page }) => {
  await openList(page);
  await openOne(page, 'Morning brief');
  await details(page, 'Steps');
  const when = main(page).getByRole('region', { name: 'When' });
  await openWhen(page);
  await when.getByRole('tab', { name: 'Through the day' }).click();
  await expect(main(page).getByTestId('sentinel-sentence')).toHaveText('Every 3 hours');
  await when.getByRole('combobox', { name: 'Every how long' }).click();
  await expect(page.getByRole('option')).toHaveText([/^minute/, /^5 minutes/, /^10 minutes/, /^15 minutes/, /^30 minutes/, /^hour/, /^2 hours/, /^3 hours/, /^6 hours/, /^12 hours/]);
  await page.getByRole('option', { name: /^15 minutes/ }).click();
  await expect(main(page).getByTestId('sentinel-sentence')).toHaveText('Every 15 minutes');
  await expect(when.getByRole('tab', { name: 'Through the day' })).toHaveAttribute('aria-selected', 'true');
  // Morning brief asks its agent: 96 times a day is worth saying.
  await expect(when).toContainText('Its agent step runs up to 96 times a day');
  await shoot(page, 'every-15-minutes');
  // Back as it was.
  await when.getByRole('tab', { name: 'Every day' }).click();
  await expect(main(page).getByTestId('sentinel-sentence')).toHaveText('Every day at 7:00');
  await expect(when).not.toContainText('Its agent step runs up to');
});
