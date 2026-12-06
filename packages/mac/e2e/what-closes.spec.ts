import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { mkdirSync, readdirSync, realpathSync, statSync } from 'node:fs';
import net from 'node:net';
import path from 'node:path';
import { expect, test, type Page } from './fixtures.js';

/**
 * The Delete and Archive dialogs list what is running for the worktree, and say it all stops (BLG-1173):
 * its servers with their ports (a click opens one), its other processes, its terminals. A few rows,
 * then "Show N more".
 */

const sidebar = (page: Page) => page.getByRole('navigation', { name: 'Sidebar' });
const SHOTS = process.env.BELUGA_SHOTS ?? path.resolve(import.meta.dirname, '../../../.beluga/scratch');

/** The demo's worktree folder of that name, under its home (its temp folders are there too). */
function worktreeDir(home: string, name: string): string {
  const look = (dir: string, depth: number): string | undefined => {
    for (const entry of readdirSync(dir)) {
      const at = path.join(dir, entry);
      if (entry === 'node_modules' || entry === '.git' || !statSync(at, { throwIfNoEntry: false })?.isDirectory()) continue;
      if (entry === name && readdirSync(at).includes('.git')) return at;
      const found = depth > 0 ? look(at, depth - 1) : undefined;
      if (found) return found;
    }
    return undefined;
  };
  const found = look(home, 8);
  if (!found) throw new Error(`No ${name} worktree under ${home}`);
  return found;
}

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = net.createServer().listen(0, '127.0.0.1', () => {
      const { port } = srv.address() as net.AddressInfo;
      srv.close(() => resolve(port));
    });
  });
}

const started: ChildProcess[] = [];
/** Left running on their own (their parent gone), as a script's background job is. */
const detached: number[] = [];

test.beforeAll(() => mkdirSync(SHOTS, { recursive: true }));
test.afterEach(() => {
  for (const c of started) c.kill('SIGKILL');
  started.length = 0;
  for (const pid of detached.splice(0)) {
    try {
      process.kill(pid, 'SIGKILL');
    } catch {
      // Gone already.
    }
  }
});

test('Delete and Archive list the servers and processes that close, with ports that open', async ({ page, demo }) => {
  test.skip(process.platform === 'win32', 'reads lsof and ps');
  // As the daemon spells it (/private/var on a Mac): Beluga tags its runs with that.
  const dir = realpathSync(worktreeDir(demo.home, 'add-auth'));
  // Three dev servers in its folder, and two processes Beluga tagged for it.
  const ports = await Promise.all([freePort(), freePort(), freePort()]);
  for (const [i, port] of ports.entries()) {
    const word = ['vite', 'storybook', 'server'][i]!;
    started.push(spawn(process.execPath, ['-e', `require('net').createServer().listen(${port}, '127.0.0.1'); setInterval(() => {}, 1000)`, word], { cwd: dir, stdio: 'ignore' }));
  }
  for (const word of ['watch', 'worker']) {
    const pid = execFileSync('sh', ['-c', `"${process.execPath}" -e 'setInterval(() => {}, 1000)' ${word} >/dev/null 2>&1 & echo $!`], { cwd: dir, env: { ...process.env, BELUGA_WORKTREE: dir }, encoding: 'utf8' });
    detached.push(Number(pid.trim()));
  }

  await page.goto('/');
  await expect(sidebar(page)).toBeVisible();
  if (!(await sidebar(page).getByRole('button', { name: 'add-auth', exact: true }).isVisible())) await sidebar(page).getByRole('button', { name: 'bob-api' }).first().click({ position: { x: 60, y: 10 } });
  const row = sidebar(page).getByRole('button', { name: 'add-auth', exact: true });
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Delete…' }).dispatchEvent('click');
  const alert = page.getByRole('alertdialog', { name: /Delete “add-auth”/ });
  const list = alert.getByRole('region', { name: 'What closes' });
  await expect(list).toContainText('Deleting it stops 3 servers and 2 processes', { timeout: 15_000 });
  await expect(list.getByRole('listitem')).toHaveCount(4);
  for (const port of ports) await expect(list.getByRole('button', { name: `:${port}` })).toBeVisible();
  await alert.screenshot({ path: path.join(SHOTS, 'what-closes-01-delete.png') });
  await list.getByRole('button', { name: 'Show 1 more' }).click();
  await expect(list.getByRole('listitem')).toHaveCount(5);
  await alert.screenshot({ path: path.join(SHOTS, 'what-closes-02-delete-all.png') });
  await alert.getByRole('button', { name: 'Cancel' }).click();

  await page.emulateMedia({ colorScheme: 'dark' });
  await row.click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Archive…' }).dispatchEvent('click');
  const archive = page.getByRole('alertdialog', { name: /Archive “add-auth”/ });
  await expect(archive.getByRole('region', { name: 'What closes' })).toContainText('Archiving it stops', { timeout: 15_000 });
  await archive.screenshot({ path: path.join(SHOTS, 'what-closes-03-archive-dark.png') });
  await archive.getByRole('button', { name: 'Cancel' }).click();
  // Nothing was stopped by looking.
  for (const c of started) expect(c.exitCode).toBeNull();
  for (const pid of detached) expect(() => process.kill(pid, 0)).not.toThrow();
});
