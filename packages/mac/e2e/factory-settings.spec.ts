import { expect, test, type Page } from './fixtures.js';

/**
 * A factory's people and settings where they already are (BLG-1588), against the demo's factory
 * scene: Settings › Your Computers › build-box is its own pane (people, sign-ins, an admin's
 * controls; inviting, approving a request and changing a role work there); the factory is one row
 * under friends that opens a card; Work has a Queue view. No factory page opens anywhere.
 */

test.use({ demoScene: 'factory' });

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const shot = (name: string): string => `../../.beluga/scratch/factory-settings/${name}.png`;

async function join(page: Page): Promise<void> {
  // One demo daemon per file: a later test in it is already in build-box.
  if (await sidebar(page).locator('[data-factory-head]').first().waitFor({ timeout: 5_000 }).then(() => true, () => false)) return;
  await sidebar(page).getByRole('button', { name: /^bob, / }).click({ timeout: 30_000 });
  const card = page.locator('[data-factory-invite]').first();
  await expect(card).toBeVisible({ timeout: 30_000 });
  await card.getByRole('button', { name: 'Join…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Join a Factory' });
  await sheet.getByRole('button', { name: 'Join', exact: true }).click();
  await sheet.getByRole('button', { name: 'Done' }).click();
}

async function openComputers(page: Page): Promise<void> {
  await page.keyboard.press('ControlOrMeta+,');
  await page.getByRole('button', { name: 'Your Computers' }).click();
}

test('a factory’s people and settings in Settings, its card under friends, and Work › Queue, light and dark', async ({ page }) => {
  test.setTimeout(240_000);
  await page.goto('/');
  await join(page);

  // Settings › Your Computers › build-box: its own pane.
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  const pane = page.locator('[data-factory-settings]');
  await expect(pane).toBeVisible();
  await expect(pane.locator('[data-member]')).toHaveCount(3);

  // Approve the join request; make Mia an admin; invite from the one main action.
  await pane.locator('[data-join-request]').getByRole('button', { name: 'Approve' }).click();
  await expect(pane.locator('[data-member]')).toHaveCount(4);
  await expect(pane.locator('[data-join-request]')).toHaveCount(0);
  await pane.getByRole('button', { name: 'More for Mia' }).click();
  await page.getByRole('menuitem', { name: 'Make Admin' }).click();
  await expect(pane.locator('[data-member] [data-role="admin"]')).toHaveCount(3);
  await pane.getByRole('button', { name: 'Invite People…' }).click();
  await expect(page.getByRole('dialog', { name: /^Invite People to build-box/ })).toBeVisible();
  await page.keyboard.press('Escape');
  await page.keyboard.press('Escape');

  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    // The pane, and the list it was matched to.
    await openComputers(page);
    await page.screenshot({ path: shot(`01-your-computers-${scheme}`) });
    await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
    await expect(page.locator('[data-factory-settings]')).toBeVisible();
    await page.screenshot({ path: shot(`02-factory-pane-${scheme}`) });
    await page.getByRole('button', { name: 'Your Computers', exact: true }).last().click();
    await page.keyboard.press('Escape');

    // The factory's group's ••• under Factories (BLG-1629), and a friend's card.
    await sidebar(page).locator('[data-factory-head]').hover();
    await sidebar(page).getByRole('button', { name: 'More for build-box' }).click();
    await expect(page.getByRole('menuitem', { name: 'build-box Settings…' })).toBeVisible();
    await page.waitForTimeout(400);
    await page.screenshot({ path: shot(`03-factory-menu-${scheme}`) });
    await page.keyboard.press('Escape');
    await sidebar(page).getByRole('button', { name: 'mia’s profile' }).first().click();
    await page.waitForTimeout(400);
    await page.screenshot({ path: shot(`04-friend-card-${scheme}`) });
    await page.keyboard.press('Escape');

    // Work › Queue, and Work › Plans beside it.
    await sidebar(page).getByRole('button', { name: 'Work', exact: true }).click();
    await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Plans' }).click();
    await page.screenshot({ path: shot(`05-work-plans-${scheme}`) });
    await page.getByRole('tablist', { name: 'Work' }).getByRole('tab', { name: 'Queue' }).click();
    await expect(page.locator('[data-factory-queue] [data-queue-item]').first()).toBeVisible();
    await page.screenshot({ path: shot(`06-work-queue-${scheme}`) });
    await sidebar(page).getByRole('button', { name: /^Chats(,|$)/ }).last().click();
  }

  // Settings… from the group's ••• goes to the pane.
  await sidebar(page).locator('[data-factory-head]').hover();
  await sidebar(page).getByRole('button', { name: 'More for build-box' }).click();
  await page.getByRole('menuitem', { name: 'build-box Settings…' }).click();
  await expect(page.locator('[data-factory-settings]')).toBeVisible();
  await expect(page.locator('[data-factory-page]')).toHaveCount(0);
});

/** The factory's page (BLG-1639): Work with how much is there and what runs, People, Health and Models; New Chat starts there. */
test('the factory’s page: its work as a count, people, health and models, and New Chat on it, light and dark', async ({ page }) => {
  test.setTimeout(180_000);
  await page.goto('/');
  await join(page);
  for (const scheme of ['light', 'dark'] as const) {
    await page.emulateMedia({ colorScheme: scheme });
    await openComputers(page);
    await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
    const pane = page.locator('[data-factory-settings]');
    // Work is a count, never a list (BLG-1732).
    await expect(pane.locator('[data-factory-work]')).toContainText(/\d+ (chat|worktree)s?.* · \d+ running/, { timeout: 30_000 });
    await expect(pane.locator('[data-member]').first()).toBeVisible();
    await expect(pane.locator('[data-factory-health]')).toBeVisible();
    // An admin sees its own models with their controls (the read-only Models group is a member's).
    await expect(pane.getByText('build-box’s Own Models', { exact: true })).toBeVisible();
    await page.screenshot({ path: shot(`20-factory-page-${scheme}`), fullPage: true });
    await pane.locator('[data-factory-health]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: shot(`21-factory-page-health-models-${scheme}`) });
    // Files and Desktop (BLG-1664): where to start browsing it, and its desktop.
    await expect(pane.locator('[data-factory-files]')).toBeVisible();
    await expect(pane.locator('[data-factory-desktop]')).not.toHaveAttribute('data-factory-desktop', 'checking');
    await pane.locator('[data-factory-desktop]').scrollIntoViewIfNeeded();
    await page.screenshot({ path: shot(`23-factory-page-files-desktop-${scheme}`) });
    await page.getByRole('button', { name: 'Your Computers', exact: true }).last().click();
    await page.keyboard.press('Escape');
  }
  // New Chat: Settings closes, a new chat whose Runs on is build-box.
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  await page.locator('[data-factory-new-chat]').click();
  await expect(page.locator('[data-factory-settings]')).toHaveCount(0);
  await expect(page.locator('[data-runs-on]').first()).toHaveAttribute('data-runs-on', /^[0-9a-f]{16}$/);
  await expect(page.getByRole('button', { name: /^Runs on build-box/ }).first()).toBeVisible();
  await page.screenshot({ path: shot('22-new-chat-on-factory') });
});

test('a sheet opened from a factory’s pane is above Settings and takes clicks, typing and Escape', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await join(page);
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  const pane = page.locator('[data-factory-settings]');
  await expect(pane).toBeVisible();

  await pane.getByRole('button', { name: 'Add…' }).first().click();
  const sheet = page.getByRole('dialog', { name: /Own Models$/ });
  await expect(sheet).toBeVisible();
  // Nothing (its own backdrop, Settings) sits over the sheet: the topmost element at its centre is inside it.
  const onTop = await sheet.evaluate((el) => {
    const r = el.getBoundingClientRect();
    const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
    return !!hit && el.contains(hit);
  });
  expect(onTop).toBe(true);
  // Real clicks and typing (no force): they fail if anything covers the sheet.
  const model = sheet.getByRole('textbox', { name: 'Model' });
  await model.click();
  await model.fill('qwen3-coder:30b');
  await expect(model).toBeFocused();
  await expect(model).toHaveValue('qwen3-coder:30b');
  // Escape closes only the sheet; Settings stays on the factory's pane.
  await page.keyboard.press('Escape');
  await expect(sheet).toHaveCount(0);
  await expect(pane).toBeVisible();
});

test('Sign Out… on your own sign-in there asks first, then the row says Sign In… again', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await join(page);
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  const pane = page.locator('[data-factory-settings]');
  await expect(pane).toBeVisible();

  // Accounts: your own Claude there first, the factory's own below it.
  const mine = pane.locator('[data-account-row="mine:claude"]');
  await expect(mine).toContainText('Signed in as a•••@example.com');
  await mine.getByRole('button', { name: 'Sign Out…' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Sign out of your Claude on build-box?' });
  await expect(confirm).toContainText('deleted from build-box');
  await expect(confirm).toContainText('waits');
  await page.screenshot({ path: shot('07-sign-out-confirm') });
  await confirm.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(confirm).toHaveCount(0);
  await expect(mine).toContainText('Not signed in');
  await expect(mine.getByRole('button', { name: 'Sign In…' })).toBeVisible();
  // The factory's own is still signed in: a different account, untouched.
  await expect(pane.locator('[data-account-row="factory:claude"]')).toContainText('Signed in as o•••@example.com');
});

test('an admin sees whose account the factory’s own Claude is, and signs it out after a confirm', async ({ page }) => {
  test.setTimeout(120_000);
  await page.goto('/');
  await join(page);
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  const pane = page.locator('[data-factory-settings]');
  const own = pane.locator('[data-account-row="factory:claude"]');
  await expect(own).toContainText('The factory’s own · Claude');
  await expect(own).toContainText('Signed in as o•••@example.com');
  await page.screenshot({ path: shot('08-own-sign-in-account') });

  await own.getByRole('button', { name: 'Sign Out…' }).click();
  const confirm = page.getByRole('alertdialog', { name: 'Sign out of the factory’s own Claude?' });
  await expect(confirm).toContainText('o•••@example.com is signed out on build-box');
  await confirm.getByRole('button', { name: 'Sign Out', exact: true }).click();
  await expect(own).toContainText('Not signed in');
});

// ---- Every control in the pane (BLG-1672): each one changes what it says, in the pane or its sheet.

async function openPane(page: Page) {
  await page.goto('/');
  await join(page);
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  const pane = page.locator('[data-factory-settings]');
  await expect(pane).toBeVisible();
  return pane;
}

/** A row of the pane by its label (Settings' rows carry it, slugged, as data-setting). */
const row = (pane: ReturnType<Page['locator']>, label: string) => pane.locator(`[data-setting="${label.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}"]`).first();

test('Rename…, How Much Runs at Once, and the factory’s own models: each saves and the pane shows it', async ({ page }) => {
  test.setTimeout(120_000);
  const pane = await openPane(page);

  // ••• › Rename…: the new name in the pane's header; then back.
  for (const name of ['build-box-2', 'build-box']) {
    await pane.getByRole('button', { name: /^More for build-box/ }).first().click();
    await page.getByRole('menuitem', { name: 'Rename…' }).click();
    const rename = page.getByRole('dialog', { name: 'Rename the Factory' });
    await rename.getByRole('textbox', { name: 'Name' }).fill(name);
    await rename.getByRole('button', { name: 'Rename' }).click();
    await expect(rename).toHaveCount(0);
    await expect(pane.locator('b').first()).toHaveText(name);
  }

  // How Much Runs at Once › Change…: a preset, saved, in its row's line.
  await row(pane, 'How Much Runs at Once').getByRole('button', { name: 'Change…' }).click();
  const limits = page.getByRole('dialog', { name: 'How Much Runs at Once' });
  await limits.getByRole('radio', { name: /^Busy/ }).check();
  await limits.getByRole('button', { name: 'Save' }).click();
  await expect(limits).toHaveCount(0);
  // Kept as picked, not found by the factory again.
  await row(pane, 'How Much Runs at Once').getByRole('button', { name: 'Change…' }).click();
  await expect(limits.getByRole('radio', { name: /^Busy/ })).toBeChecked();
  await limits.getByRole('button', { name: 'Close' }).click();
  await expect(row(pane, 'How Much Runs at Once')).toContainText('8 at once, 3 for each person');

  // Own Models › Add…: a local model and a port to look at, both listed at once; the model removed from the pane.
  await row(pane, 'Add a Local Model').getByRole('button', { name: 'Add…' }).click();
  const runners = page.getByRole('dialog', { name: /Own Models$/ });
  await runners.getByRole('textbox', { name: 'Model' }).fill('llama3:8b');
  await runners.getByRole('button', { name: 'Add Endpoint' }).click();
  await expect(runners.getByRole('listitem').filter({ hasText: 'llama3:8b' })).toBeVisible();
  await runners.getByRole('textbox', { name: 'Port' }).fill('8090');
  await runners.getByRole('button', { name: 'Look There' }).click();
  await expect(runners.locator('[data-server-port="8090"]')).toBeVisible();
  await runners.locator('[data-server-port="8090"]').getByRole('button', { name: 'Forget port 8090' }).click();
  await expect(runners.locator('[data-server-port="8090"]')).toHaveCount(0);
  await page.keyboard.press('Escape');
  await expect(runners).toHaveCount(0);
  await pane.getByRole('button', { name: 'Remove llama3:8b' }).click();
  await expect(pane.getByRole('button', { name: 'Remove llama3:8b' })).toHaveCount(0);
  // What it answered is said in the pane (the window draws no toasts).
  await expect(pane.locator('[data-factory-said="success"]')).toHaveText('Removed llama3:8b.');

  // Use Its Models Here: the switch answers in its row, whether this Mac could or not.
  const here = row(pane, 'Use Its Models Here');
  await here.getByRole('switch', { name: 'Use Its Models Here' }).click();
  await expect(here).toContainText(/model picker now|Couldn’t use/);
});

test('Upkeep, the mailbox and Slack: each switch and Save changes the factory', async ({ page }) => {
  test.setTimeout(120_000);
  const pane = await openPane(page);

  // Upkeep › Change…: a cleanup preset and the backup folder, saved; open again, they are kept.
  await row(pane, 'Upkeep').getByRole('button', { name: 'Change…' }).click();
  let upkeep = page.getByRole('dialog', { name: 'Upkeep' });
  await upkeep.getByRole('radio', { name: 'After a month' }).check();
  await upkeep.getByRole('textbox', { name: 'Backup folder on the factory' }).fill('/srv/backups');
  await upkeep.getByRole('checkbox', { name: /Update Beluga by itself/ }).uncheck();
  await upkeep.getByRole('button', { name: 'Save' }).click();
  await expect(upkeep).toHaveCount(0);
  await row(pane, 'Upkeep').getByRole('button', { name: 'Change…' }).click();
  upkeep = page.getByRole('dialog', { name: 'Upkeep' });
  await expect(upkeep.getByRole('radio', { name: 'After a month' })).toBeChecked();
  await expect(upkeep.getByRole('textbox', { name: 'Backup folder on the factory' })).toHaveValue('/srv/backups');
  await expect(upkeep.getByRole('checkbox', { name: /Update Beluga by itself/ })).not.toBeChecked();
  // Its mailbox switch for everyone, then New Address… asks before it cuts friends off.
  await upkeep.getByRole('checkbox', { name: 'Let Members Keep a Mailbox for Outside Friends' }).check();
  await expect(upkeep.getByRole('checkbox', { name: 'Let Members Keep a Mailbox for Outside Friends' })).toBeChecked();
  await upkeep.getByRole('button', { name: 'New Address…' }).click();
  await upkeep.getByRole('button', { name: 'New Address', exact: true }).click();
  await expect(upkeep.getByRole('button', { name: 'New Address…' })).toBeVisible();
  await page.keyboard.press('Escape');

  // Mailbox › Change…: your own box, on; its line says so.
  await row(pane, 'Mailbox for Outside Friends').getByRole('button', { name: 'Change…' }).click();
  const mailbox = page.getByRole('dialog', { name: 'Mailbox for Outside Friends' });
  await mailbox.getByRole('checkbox', { name: /Keep My Messages on build-box/ }).check();
  await expect(mailbox.locator('[data-drop-use="mine"]')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(row(pane, 'Mailbox for Outside Friends')).toContainText('Your messages wait there');

  // Slack: the switch connects and disconnects it.
  const slack = row(pane, 'Slack').getByRole('switch', { name: 'Slack' });
  await slack.click();
  await expect(slack).toHaveAttribute('aria-checked', 'true');
  await expect(row(pane, 'Slack')).toContainText('in Acme');
  await slack.click();
  await expect(slack).toHaveAttribute('aria-checked', 'false');
});

test('an admin turns the mailbox on from its own sheet, not only from Upkeep', async ({ page }) => {
  test.setTimeout(90_000);
  const pane = await openPane(page);
  // From the last test it is on: off from Upkeep first, so the mailbox sheet starts where a new factory does.
  await row(pane, 'Upkeep').getByRole('button', { name: 'Change…' }).click();
  const upkeep = page.getByRole('dialog', { name: 'Upkeep' });
  await upkeep.getByRole('checkbox', { name: 'Let Members Keep a Mailbox for Outside Friends' }).uncheck();
  await expect(upkeep.getByRole('checkbox', { name: 'Let Members Keep a Mailbox for Outside Friends' })).not.toBeChecked();
  await page.keyboard.press('Escape');
  await row(pane, 'Mailbox for Outside Friends').getByRole('button', { name: 'Change…' }).click();
  const mailbox = page.getByRole('dialog', { name: 'Mailbox for Outside Friends' });
  await mailbox.getByRole('checkbox', { name: 'Let Members Keep a Mailbox for Outside Friends' }).check();
  await expect(mailbox.getByRole('checkbox', { name: /Keep My Messages on build-box/ })).toBeVisible();
});

test('Set Up…: Install, Add Project, Set and Paste a .env each show their result in the sheet', async ({ page }) => {
  test.setTimeout(120_000);
  const pane = await openPane(page);
  await row(pane, 'Set Up').getByRole('button', { name: 'Set Up…' }).click();
  const setup = page.getByRole('dialog', { name: 'Set Up build-box' });
  await expect(setup.locator('[data-setup-line="tools"]')).toBeVisible();

  await setup.getByRole('list', { name: 'Tools' }).getByRole('button', { name: 'Install' }).click();
  await expect(setup.getByText('gh is installed.')).toBeVisible();
  await expect(setup.getByRole('list', { name: 'Tools' }).getByRole('button', { name: 'Install' })).toHaveCount(0);

  // A refusal says why, in the sheet (before: nothing showed, the window draws no toasts).
  await setup.getByRole('textbox', { name: 'A git URL' }).fill('-oops');
  await setup.getByRole('button', { name: 'Add Project' }).click();
  // Said by the window's error line, above the sheet; closing it leaves the sheet open (BLG-1687).
  const refused = page.locator('[data-error-line="error"]');
  await expect(refused).toBeVisible();
  await refused.getByRole('button', { name: 'Close' }).click();
  await expect(refused).toHaveCount(0);
  await expect(setup).toBeVisible();
  await setup.getByRole('textbox', { name: 'A git URL' }).fill('https://github.com/acme/web.git');
  await setup.getByRole('button', { name: 'Add Project' }).click();
  await expect(setup.getByText('Cloning web…')).toBeVisible();

  const vars = setup.locator('[data-setup-project="landing"]');
  await vars.getByRole('textbox', { name: 'Variable name' }).fill('API_KEY');
  await vars.getByLabel('Value of API_KEY').fill('s3cret');
  await vars.getByRole('button', { name: 'Set', exact: true }).click();
  await expect(vars).toContainText('API_KEY');
  await vars.getByRole('button', { name: 'Paste a .env…' }).click();
  await vars.getByRole('textbox', { name: 'A .env for landing' }).fill('SENTRY_DSN=x\nREDIS_URL=y');
  await vars.getByRole('button', { name: 'Set Them' }).click();
  await expect(vars).toContainText('SENTRY_DSN');
  await expect(vars).toContainText('REDIS_URL');
  await expect(setup).not.toContainText('s3cret');
});

test('a tall sheet over Settings scrolls with the wheel, and so does the pane under it', async ({ page }) => {
  test.setTimeout(90_000);
  await page.setViewportSize({ width: 1100, height: 560 });
  const pane = await openPane(page);
  // The pane: the wheel over it moves Settings' scroller.
  await pane.hover();
  const before = await page.evaluate(() => document.querySelector('[data-factory-settings]')!.getBoundingClientRect().top);
  await page.mouse.wheel(0, 600);
  await expect.poll(() => page.evaluate(() => document.querySelector('[data-factory-settings]')!.getBoundingClientRect().top)).toBeLessThan(before - 100);

  // Upkeep is taller than the window: its body scrolls to Save's neighbours, and Save stays reachable.
  await row(pane, 'Upkeep').getByRole('button', { name: 'Change…' }).click();
  const upkeep = page.getByRole('dialog', { name: 'Upkeep' });
  const last = upkeep.getByRole('checkbox', { name: /Update Beluga by itself/ });
  const box = (await upkeep.boundingBox())!;
  await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2);
  await page.mouse.wheel(0, 2_000);
  await expect(last).toBeInViewport();
  await last.click();
  await expect(upkeep.getByRole('button', { name: 'Save' })).toBeInViewport();
  await page.screenshot({ path: shot('30-upkeep-scrolled') });
  await page.keyboard.press('Escape');
});

test('the Invite sheet fits, copies its link and code, and invites a friend', async ({ page }) => {
  test.setTimeout(90_000);
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const pane = await openPane(page);
  await pane.getByRole('button', { name: 'Invite People…' }).click();
  const invite = page.getByRole('dialog', { name: /^Invite People to build-box/ });
  // The long link stays inside the sheet: both copy buttons are within its edges (before: pushed past them).
  const edge = (await invite.boundingBox())!;
  for (const name of ['Copy Invite Link', 'Copy Code']) {
    const b = (await invite.getByRole('button', { name }).boundingBox())!;
    expect(b.x + b.width).toBeLessThanOrEqual(edge.x + edge.width);
    expect(b.x).toBeGreaterThanOrEqual(edge.x);
  }
  await expect(invite.getByLabel('Invite code')).toHaveText('BUILDBOX2468');
  const clip = (): Promise<string> => page.evaluate(() => navigator.clipboard.readText());
  await invite.getByRole('button', { name: 'Copy Invite Link' }).click();
  await expect.poll(clip).toMatch(/^beluga:\/\/factory#/);
  await invite.getByRole('button', { name: 'Copy Code' }).click();
  await expect.poll(clip).toBe('BUILDBOX2468');
  await page.screenshot({ path: shot('31-invite') });
  // A friend, chosen and invited: the sheet closes.
  await invite.getByRole('combobox', { name: 'Add a friend' }).click();
  await page.getByRole('option').first().click();
  await expect(invite.getByRole('list', { name: 'Chosen' }).getByRole('listitem')).toHaveCount(1);
  await invite.getByRole('button', { name: 'Invite', exact: true }).click();
  await expect(invite).toHaveCount(0);
});

test('Remove… takes a member out after a confirm; Show in Sidebar and Update Beluga… open what they say', async ({ page }) => {
  test.setTimeout(90_000);
  const pane = await openPane(page);
  const before = await pane.locator('[data-member]').count();
  await pane.getByRole('button', { name: 'More for Mia' }).click();
  await page.getByRole('menuitem', { name: 'Remove Mia…' }).click();
  await page.getByRole('alertdialog', { name: /^Remove Mia/ }).getByRole('button', { name: 'Remove', exact: true }).click();
  await expect(pane.locator('[data-member]')).toHaveCount(before - 1);

  await pane.getByRole('button', { name: /^More for build-box/ }).first().click();
  await page.getByRole('menuitem', { name: /^Update Beluga on build-box/ }).click();
  await expect(page.getByRole('dialog', { name: /Update/ })).toBeVisible();
  await page.keyboard.press('Escape');

  await pane.getByRole('button', { name: /^More for build-box/ }).first().click();
  await page.getByRole('menuitem', { name: 'Show in Sidebar' }).click();
  await expect(page.locator('[data-factory-settings]')).toHaveCount(0);
  await expect(sidebar(page).locator('[data-factory-head]')).toBeVisible();
});

test('as a member: no admin controls, Set Up reads only, and Leave… takes you out; joining again, Decline answers a request', async ({ page }) => {
  test.setTimeout(150_000);
  const pane = await openPane(page);
  // Make yourself a member (other admins stay).
  await pane.getByRole('button', { name: /^More for Ada/ }).click();
  await page.getByRole('menuitem', { name: 'Make Member' }).click();
  await expect(pane.getByRole('button', { name: 'Invite People…' })).toHaveCount(0);
  await expect(pane.getByRole('button', { name: 'Add…' })).toHaveCount(0);
  await expect(pane.getByRole('switch', { name: 'Slack' })).toHaveCount(0);
  await row(pane, 'Set Up').getByRole('button', { name: 'Set Up…' }).click();
  const setup = page.getByRole('dialog', { name: 'Set Up build-box' });
  await expect(setup).toContainText('Ask an admin to change it.');
  await expect(setup.locator('[data-setup-line="tools"]')).toBeVisible();
  await expect(setup.getByRole('button', { name: 'Install' })).toHaveCount(0);
  await expect(setup.getByRole('button', { name: 'Add Project' })).toHaveCount(0);
  await page.screenshot({ path: shot('32-member-setup') });
  await page.keyboard.press('Escape');

  // Leave…: asks, then you are out, back on Your Computers.
  await pane.getByRole('button', { name: /^More for build-box/ }).first().click();
  await page.getByRole('menuitem', { name: 'Leave build-box…' }).click();
  await page.getByRole('alertdialog', { name: 'Leave build-box?' }).getByRole('button', { name: 'Leave', exact: true }).click();
  await expect(page.locator('[data-factory-settings]')).toHaveCount(0);
  await expect(page.locator('[data-factory]')).toHaveCount(0);
  await page.keyboard.press('Escape');

  // Join again (a fresh build-box, you its admin): Decline answers Zoe's request.
  await sidebar(page).getByRole('button', { name: /^bob, / }).click({ timeout: 30_000 });
  const card = page.locator('[data-factory-invite]').first();
  await card.getByRole('button', { name: 'Join…' }).click();
  const sheet = page.getByRole('dialog', { name: 'Join a Factory' });
  await sheet.getByRole('button', { name: 'Join', exact: true }).click();
  await sheet.getByRole('button', { name: 'Done' }).click();
  await openComputers(page);
  await page.locator('[data-factory]').getByRole('button', { name: 'Settings…' }).click();
  const again = page.locator('[data-factory-settings]');
  await again.locator('[data-join-request]').getByRole('button', { name: 'Decline' }).click();
  await expect(again.locator('[data-join-request]')).toHaveCount(0);
  await expect(again.locator('[data-member]')).toHaveCount(3);
});
