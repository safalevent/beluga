import { expect, test, type Page } from './fixtures.js';

/**
 * A group of questions: back to one you answered (its answer still there, to change), one skipped on
 * its own, sent when you say so, and kept in the chat with the answers, after a reload too.
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const composer = (page: Page) => page.locator('textarea:not(.xterm-helper-textarea)').first();
const SHOTS = process.env.BELUGA_SHOTS;
const shot = async (page: Page, name: string): Promise<void> => void (SHOTS ? await page.screenshot({ path: `${SHOTS}/${name}.png` }) : undefined);

// A 2×2 red PNG, pasted in the box.
const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAFklEQVR4nGP8z8DAwMDAxMDAwMDAAAANHQEDK+mmyAAAAABJRU5ErkJggg==';
const pasteImage = (page: Page): Promise<void> =>
  composer(page).evaluate((el, b64) => {
    const data = new DataTransfer();
    data.items.add(new File([Uint8Array.from(atob(b64), (c) => c.charCodeAt(0))], 'hello.png', { type: 'image/png' }));
    el.dispatchEvent(new ClipboardEvent('paste', { clipboardData: data, bubbles: true, cancelable: true }));
  }, PNG);

async function openChat(page: Page, name: string): Promise<void> {
  await expect(sidebar(page)).toBeVisible();
  const row = sidebar(page).getByRole('button', { name, exact: true });
  if (!(await row.isVisible())) await sidebar(page).getByRole('button', { name: 'landing' }).first().click({ position: { x: 60, y: 10 } });
  await row.click();
  await expect(composer(page)).toHaveAttribute('placeholder', new RegExp(name));
}

async function askedIn(page: Page, name: string): Promise<void> {
  await page.goto('/');
  await openChat(page, name);
  await composer(page).fill('Ask me a few questions about auth first');
  await composer(page).press('Enter');
  await expect(page.getByText('1 of 3')).toBeVisible({ timeout: 30_000 });
}

test('go back, change an answer, skip one question, send, and read them in the chat after a reload', async ({ page }) => {
  await askedIn(page, 'new-hero');
  const option = (name: RegExp) => page.getByRole('button', { name });
  const back = page.getByRole('button', { name: 'Previous question' });
  const send = page.getByRole('button', { name: 'Send answers' });
  await expect(back).toBeDisabled();
  await option(/Redis/).click();
  await expect(page.getByText('2 of 3')).toBeVisible();
  await option(/Lint/).click();
  await option(/Types/).click();
  await page.getByRole('button', { name: 'Done' }).click();
  await expect(page.getByText('3 of 3')).toBeVisible();
  // Your own words and an image, sent from the box.
  await composer(page).fill('Say hello in plain words');
  await pasteImage(page);
  await expect(composer(page)).toHaveValue(/\[\d+\shello\]/);
  await composer(page).press('Enter');
  await expect(page.getByTestId('given-answer')).toContainText('Say hello in plain words');
  await expect(page.getByTestId('given-answer').locator('img')).toBeVisible();
  await expect(send).toBeVisible();
  await shot(page, '01-all-answered');

  // Back: the ticks and the option are as they were. The middle one is skipped, the first changed.
  await back.click();
  await expect(option(/Lint/)).toHaveAttribute('aria-pressed', 'true');
  await expect(option(/Types/)).toHaveAttribute('aria-pressed', 'true');
  await expect(option(/End-to-end/)).toHaveAttribute('aria-pressed', 'false');
  await shot(page, '02-back-ticks-kept');
  await page.getByRole('button', { name: 'Skip', exact: true }).click();
  await expect(page.getByText('2 answered, 1 skipped.')).toBeVisible();
  await back.click();
  await expect(page.getByText('You skipped this one.')).toBeVisible();
  await shot(page, '03-skipped-one');
  await back.click();
  await expect(option(/Redis/)).toHaveAttribute('aria-pressed', 'true');
  await shot(page, '04-back-option-kept');
  await option(/Postgres/).click();

  // Your words go back in the box to change, the image with them.
  await page.getByTestId('given-answer').getByRole('button', { name: 'Edit' }).click();
  await expect(composer(page)).toHaveValue(/^Say hello in plain words \[\d+\s[^\]]+\]/);
  await composer(page).fill((await composer(page).inputValue()).replace('plain words', 'plain words, no emoji'));
  await composer(page).press('Enter');
  await expect(page.getByTestId('given-answer')).toContainText('no emoji');
  await send.click();

  const kept = page.locator('[data-asked-block]').last();
  const reads = async (): Promise<void> => {
    await expect(kept).toContainText('2 of 3 questions answered');
    await expect(kept.getByRole('listitem')).toHaveText([/session store.*Postgres/s, /checks run.*Skipped/s, /login page.*no emoji/s]);
    await expect(kept.locator('img')).toBeVisible();
    await expect(kept.locator('[aria-pressed], textarea')).toHaveCount(0);
  };
  await reads();
  // The agent is told which one was skipped, and the others.
  await expect(page.locator('[data-turn="done"]').last()).toContainText(/Sessions: Postgres.*Checks: \(Skipped: the user chose not to answer.*Copy: Say hello in plain words, no emoji/s, { timeout: 30_000 });
  await shot(page, '05-sent');
  // In its place in the turn: before what the agent said with it.
  const [card, said] = [await kept.boundingBox(), await page.getByText("Here's what I have").boundingBox()];
  expect(card!.y).toBeLessThan(said!.y);
  await page.reload();
  await openChat(page, 'new-hero');
  await reads();
  await shot(page, '06-after-reload');
});

test('Skip all still skips the whole group, and the chat says so', async ({ page }) => {
  await askedIn(page, 'new-hero');
  await page.getByRole('button', { name: /Redis/ }).click();
  await page.getByRole('button', { name: 'Skip all' }).click();
  const kept = page.locator('[data-asked-block]').last();
  await expect(kept).toContainText('3 questions skipped');
  await expect(kept.getByText('Skipped', { exact: true })).toHaveCount(3);
  await shot(page, '07-skipped-all');
});
