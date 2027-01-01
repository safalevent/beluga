import { execFileSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { SocketClient } from '../../../src/ipc/socket-client.js';
import { expect, test } from './fixtures.js';
import { places } from './helpers.js';

/** Plugins (docs/plugins.md): one is added, turned on, used, changed in its folder and reloaded, and turned off. */
test('a plugin changes the window, follows its folder on a reload, and leaves nothing behind', async ({ page, demo }) => {
  // Not in the demo's own home: that is private, and no plugin is read from there.
  const dir = path.join(mkdtempSync(path.join(os.tmpdir(), 'beluga-e2e-plugin-')), 'field-notes');
  cpSync(path.join(import.meta.dirname, 'plugin-fixture'), dir, { recursive: true });
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  try {
    await page.goto('/');
    const bar = places(page);
    await expect(bar.getByRole('button')).toHaveCount(4);
    await client.api.plugins.add(dir);

    // Off until you say yes, to a list of what it can do.
    await page.keyboard.press('ControlOrMeta+,');
    await page.getByRole('button', { name: 'Plugins', exact: true }).click();
    await page.getByRole('switch', { name: 'Field Notes' }).click();
    const sheet = page.getByRole('dialog', { name: 'Turn on Field Notes?' });
    await expect(sheet.locator('[data-ability="mod"]')).toBeVisible();
    // (The open sheet hides the rest of the window from roles.)
    await expect(page.locator('[data-place]')).toHaveCount(4);
    await sheet.getByRole('button', { name: 'Turn On' }).click();
    await expect(page.getByRole('switch', { name: 'Field Notes' })).toBeChecked();
    await page.getByRole('button', { name: 'Close' }).click();

    // Its place, its page with the project you pick, and what it keeps.
    await bar.getByRole('button', { name: 'Notes', exact: true }).click();
    const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
    await sidebar.getByRole('button', { name: 'bob-api', exact: true }).click();
    const notes = page.frameLocator('iframe[title="Field Notes"]:not([aria-hidden])');
    await notes.getByRole('textbox', { name: 'A new note' }).fill('Check the login page');
    await notes.getByRole('button', { name: 'Add' }).click();
    await expect(notes.getByText('Check the login page')).toBeVisible();
    await expect(bar.getByRole('button', { name: 'Notes, 1 new' })).toBeVisible();

    // Beluga's own parts, asked for by the page: tabs in the toolbar, the real chat beside the notes, a dialog.
    const main = page.locator('header');
    await expect(main.getByRole('tab', { name: 'All Notes 1' })).toHaveAttribute('aria-selected', 'true');
    await main.getByRole('tab', { name: 'This Week 1' }).click();
    await expect(main.getByRole('tab', { name: 'This Week 1' })).toHaveAttribute('aria-selected', 'true');
    await notes.getByRole('button', { name: 'Ask About It' }).click();
    const chat = page.locator('[data-plugin-chat]');
    await expect(chat.getByText('About this note of mine: Check the login page')).toBeVisible();
    // Unsent words are there again when the chat comes back; and all of it stays inside the page, wherever the page puts it.
    await chat.getByRole('textbox').fill('Not sent yet');
    const pick = async (item: string): Promise<void> => {
      await main.getByRole('button', { name: 'More' }).click();
      await page.getByRole('menuitem', { name: item }).click();
    };
    await pick('Remove All…');
    await expect(page.getByText('Asked by Field Notes, a plugin.')).toBeVisible();
    await page.getByRole('button', { name: 'Cancel' }).click();
    await expect(notes.getByText('Check the login page')).toBeVisible();
    const inside = page.frames().find((f) => f.url().endsWith('/ui/notes.html'))!;
    const place = (css: string): Promise<void> => inside.evaluate((c) => void (document.querySelector('aside')!.style.cssText = c), css);
    await place('position:fixed;left:-240px;top:-180px;width:400px;height:300px');
    await expect.poll(async () => (await chat.boundingBox())!.x - (await page.locator('[data-plugin-screen]').boundingBox())!.x).toBeGreaterThanOrEqual(0);
    await place('display:none');
    await expect(chat).toBeHidden();
    await place('');
    await expect(chat.getByRole('textbox')).toContainText('Not sent yet');
    await pick('Hide the Chat');
    await expect(chat).toHaveCount(0);

    // A page is kept apart from the window: no way to its document, and no permission it didn't ask for.
    expect(await inside.evaluate(() => { try { return String(window.parent.document); } catch { return 'apart'; } })).toBe('apart');
    expect(await inside.evaluate(() => (window as unknown as { beluga: { call(m: string): Promise<unknown> } }).beluga.call('plugins.turnOff').then(() => 'yes', (e: Error) => e.message))).toContain('permissions');

    // Changed in the folder, then reloaded: the open page is the new one, with its notes.
    const file = path.join(dir, 'ui/notes.html');
    writeFileSync(file, readFileSync(file, 'utf8').replace('Write a note', 'What did you see?'));
    await client.api.plugins.reload('field-notes');
    await expect(notes.getByPlaceholder('What did you see?')).toBeVisible();
    await expect(notes.getByText('Check the login page')).toBeVisible();

    // The mod's button is there once, reloaded or not.
    await bar.getByRole('button', { name: /^Chats/ }).click();
    await client.api.plugins.reload('field-notes');
    await page.evaluate(() => {
      const w = window as unknown as { __belugaState(): { projects: Array<{ name: string; workspaces: Array<{ id: string; kind: string; archived?: boolean }> }> }; __belugaGo(v: unknown): void };
      const id = w.__belugaState().projects.find((p) => p.name === 'bob-api')!.workspaces.find((x) => x.kind === 'worktree' && !x.archived)!.id;
      w.__belugaGo({ kind: 'workspace', id, tab: 'chat' });
    });
    await expect(page.getByRole('button', { name: 'Keep as Note' })).toHaveCount(1);

    // A window without plugins, and then off for good: Beluga as it was.
    await page.goto('/?safe=1');
    await expect(page.getByText('Plugins are off in this window')).toBeVisible();
    await expect(bar.getByRole('button')).toHaveCount(4);
    await page.goto('/');
    await expect(bar.getByRole('button')).toHaveCount(5);
    await client.api.plugins.turnOff('field-notes');
    await expect(bar.getByRole('button')).toHaveCount(4);
    await expect(page.locator('style[data-plugin-style]')).toHaveCount(0);
    await client.api.plugins.remove('field-notes', true);
  } finally {
    client.close();
    rmSync(path.dirname(dir), { recursive: true, force: true });
  }
});

/** Updates from Git: a page that is in use holds one back, and one that wants to do more waits for a yes. */
test('a plugin follows its branch online, not while you write in its page, and asks before it does more', async ({ page, demo }) => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'beluga-e2e-plugin-'));
  const [author, dir] = [path.join(root, 'author'), path.join(root, 'field-notes')];
  const git = (cwd: string, ...args: string[]): void => void execFileSync('git', ['-c', 'user.name=Ann', '-c', 'user.email=ann@example.com', ...args], { cwd, stdio: 'pipe' });
  const release = (file: string, was: string, now: string, version: string): void => {
    for (const [at, a, b] of [[file, was, now], ['beluga-plugin.json', /"version": "[^"]+"/, `"version": "${version}"`]] as const) writeFileSync(path.join(author, at), readFileSync(path.join(author, at), 'utf8').replace(a, b));
    git(author, 'add', '-A');
    git(author, 'commit', '-qm', version);
  };
  cpSync(path.join(import.meta.dirname, 'plugin-fixture'), author, { recursive: true });
  git(author, 'init', '-q', '-b', 'main');
  release('ui/notes.html', 'await beluga.ready;', "await beluga.ready;\n      beluga.beforeReload(() => (document.querySelector('input').value ? 'you are writing a note.' : true));", '1.0.0');
  git(root, 'clone', '-q', author, dir);
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  const settings = async (): Promise<void> => {
    await page.keyboard.press('ControlOrMeta+,');
    await page.getByRole('button', { name: 'Plugins', exact: true }).click();
  };
  const close = (): Promise<void> => page.getByRole('button', { name: 'Close' }).click();
  try {
    await page.goto('/');
    await expect(places(page).getByRole('button')).toHaveCount(4);
    await client.api.plugins.add(dir);
    await settings();
    await page.getByRole('switch', { name: 'Field Notes', exact: true }).click();
    const on = page.getByRole('dialog', { name: 'Turn on Field Notes?' });
    const box = on.getByRole('checkbox', { name: 'Update automatically' });
    await expect(box).not.toBeChecked();
    await box.click();
    await on.getByRole('button', { name: 'Turn On' }).click();
    const updates = page.getByRole('switch', { name: 'Update Field Notes automatically' });
    await expect(updates).toBeChecked();
    await close();

    // A note half written: the new version waits, and the words stay.
    await places(page).getByRole('button', { name: 'Notes', exact: true }).click();
    await page.getByRole('navigation', { name: 'Sidebar' }).getByRole('button', { name: 'bob-api', exact: true }).click();
    const note = page.frameLocator('iframe[title="Field Notes"]:not([aria-hidden])').getByRole('textbox', { name: 'A new note' });
    await note.fill('Half a note');
    release('ui/notes.html', 'Write a note', 'What did you see?', '1.1.0');
    await client.api.plugins.setUpdates('field-notes', true);
    await settings();
    await expect(page.getByText('Version 1.1.0 waits: you are writing a note.')).toBeVisible();
    await close();
    await expect(note).toHaveValue('Half a note');
    await note.fill('');
    await client.api.plugins.setUpdates('field-notes', true);
    await expect(note).toHaveAttribute('placeholder', 'What did you see?');

    // One that wants to do more: the old one goes on until you say yes.
    release('beluga-plugin.json', '"chats"]', '"chats", "notify"]', '1.2.0');
    await client.api.plugins.setUpdates('field-notes', true);
    await settings();
    await page.getByRole('button', { name: 'Look…' }).click();
    await expect(page.getByRole('dialog').locator('[data-ability="notify"]')).toBeVisible();
    expect(readFileSync(path.join(dir, 'beluga-plugin.json'), 'utf8')).toContain('1.1.0');
    await page.getByRole('button', { name: 'Update', exact: true }).click();
    await expect.poll(() => client.store.getState().plugins.items.find((p) => p.id === 'field-notes')?.manifest?.version).toBe('1.2.0');

    // Off: the next one stays online.
    await updates.click();
    await expect(updates).not.toBeChecked();
    await client.api.plugins.remove('field-notes', true);
  } finally {
    client.close();
    rmSync(root, { recursive: true, force: true });
  }
});

/** The example that comes with Beluga, where its place goes, and a plugin made from an idea, changed in the chat beside its page. */
test('Notes comes with Beluga, a place goes where you put it, and an idea of your own becomes a plugin', async ({ page, demo }) => {
  const client = await SocketClient.connect({ url: demo.endpoint.url, token: demo.endpoint.token, kind: 'test', version: 'e2e' });
  const items = () => client.store.getState().plugins.items;
  try {
    await page.goto('/');
    const bar = places(page);
    await expect(bar.getByRole('button')).toHaveCount(4);

    // Listed and off; a click and a yes turn it on. It has no full trust.
    await page.keyboard.press('ControlOrMeta+,');
    await page.getByRole('button', { name: 'Plugins', exact: true }).click();
    await page.getByRole('switch', { name: 'Notes', exact: true }).click();
    const sheet = page.getByRole('dialog', { name: 'Turn on Notes?' });
    await expect(sheet.locator('[data-ability="chats"]')).toBeVisible();
    await expect(sheet.locator('[data-ability="mod"], [data-ability="programs"], [data-ability="beluga"]')).toHaveCount(0);
    await sheet.getByRole('button', { name: 'Turn On' }).click();
    await page.getByRole('button', { name: 'Close' }).click();

    // What you write on one page is in the list on the other.
    const place = page.locator('nav [data-place="notes"]');
    await place.click();
    await page.locator('header').getByRole('button', { name: 'New Note' }).click();
    await page.frameLocator('iframe[title="Notes"]').last().getByRole('textbox', { name: 'Note' }).fill('Release week');
    const sidebar = page.getByRole('navigation', { name: 'Sidebar' });
    await expect(sidebar.frameLocator('iframe').getByRole('button', { name: /Release week/ })).toBeVisible();

    // ⌘K opens the page for a new one, also when it wasn't there to hear it.
    await bar.getByRole('button', { name: /^Chats/ }).click();
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('New Note');
    await page.getByRole('dialog').getByText('New Note', { exact: true }).click();
    await expect(page.frameLocator('iframe[title="Notes"]').last().getByRole('textbox', { name: 'Note' })).toHaveValue('');
    await expect(place).toHaveAttribute('aria-current', 'page');
    await sidebar.frameLocator('iframe').getByRole('button', { name: /Release week/ }).click();
    await expect(page.frameLocator('iframe[title="Notes"]').last().getByRole('textbox', { name: 'Note' })).toHaveValue('Release week');

    // Its place goes where you say, and stays there in a new window.
    const move = async (to: string): Promise<void> => {
      await place.click({ button: 'right' });
      await page.getByText(to, { exact: true }).click();
    };
    await move('On a Row of Its Own');
    await expect(page.getByRole('group', { name: 'Your plugins' }).locator('[data-place="notes"]')).toBeVisible();
    await move('In the Sidebar');
    await expect(page.locator('[data-place-rows] [data-place="notes"]')).toBeVisible();
    await expect(bar.getByRole('button')).toHaveCount(4);
    await page.reload();
    await expect(page.locator('[data-place-rows] [data-place="notes"]')).toBeVisible();

    // An idea: nothing is made before you say who it is for.
    await page.keyboard.press('ControlOrMeta+k');
    await page.keyboard.type('Make a Plugin');
    await page.keyboard.press('Enter');
    const idea = page.getByRole('dialog', { name: 'What should Beluga do for you?' });
    await idea.getByRole('textbox', { name: 'Your idea' }).fill('A page with my open pull requests');
    await expect(idea.getByRole('button', { name: 'Make the Plugin' })).toBeDisabled();
    await idea.getByRole('radio', { name: 'Everyone' }).click();
    await expect(idea.getByRole('button', { name: 'Write the Issue…' })).toBeEnabled();
    await idea.getByRole('radio', { name: 'Only Me' }).click();
    await idea.getByRole('textbox', { name: 'Name' }).fill('Pull Requests');
    await idea.getByRole('button', { name: 'Make the Plugin' }).click();
    const builder = page.locator('[data-plugin-builder="pull-requests"]');
    await expect(builder.getByText('A page with my open pull requests')).toBeVisible();
    await expect(page.frameLocator('iframe[title="Pull Requests"]').getByRole('heading', { name: 'It works' })).toBeVisible();
    await expect.poll(() => items().find((p) => p.id === 'pull-requests')?.chat).toBeTruthy();

    // The example isn't yours to change; a copy is, with your notes in it and in its place.
    await page.locator('[data-place-rows] [data-place="notes"]').click();
    await page.getByRole('button', { name: 'Change Notes' }).click();
    await page.getByRole('button', { name: 'Make My Copy' }).click();
    await expect(page.locator('[data-plugin-builder="my-beluga-notes"] [data-plugin-chat]')).toBeVisible();
    await expect(page.frameLocator('iframe[title="Notes"]').last().getByRole('textbox', { name: 'Note' })).toHaveValue('Release week');
    expect(items().map((p) => [p.id, p.status])).toEqual([['beluga-notes', 'off'], ['pull-requests', 'on'], ['my-beluga-notes', 'on']]);
  } finally {
    client.close();
  }
});
