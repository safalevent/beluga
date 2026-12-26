import { expect, test } from './fixtures.js';

/** A sentinel with a question swims into the window's corner, wherever you are (docs/sentinel-bots.md, One comes by). */
test.use({ visits: true });

test('one comes by with what it asks: a tap answers it, and among the sentinels nobody comes', async ({ page }) => {
  await page.goto('/');
  const places = page.getByRole('navigation', { name: 'Sidebar' }).getByRole('group', { name: 'Places' });
  await places.getByRole('button', { name: /^Chats/ }).click();
  const visit = page.getByTestId('sentinel-visit');
  // The newest question first, with the number it is about.
  await expect(visit).toContainText('Shall I write to that customer?', { timeout: 20_000 });
  await expect(visit).toContainText('Failed payments');
  await visit.getByRole('button', { name: 'Leave It' }).click();
  await expect(visit).toHaveCount(0);
  // Then the next one, until you go where they all are.
  await expect(visit).toContainText('after a deploy', { timeout: 20_000 });
  await places.getByRole('button', { name: /^Pod/ }).click();
  await expect(visit).toHaveCount(0);
});
