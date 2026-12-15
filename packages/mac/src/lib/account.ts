import { useEffect, useSyncExternalStore } from 'react';
import type { AccountStatus } from '@beluga/account/views.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import { inApp } from './boot.js';

/**
 * Your account in this window (BLG-1346): what account.status last said, read again after every
 * account action and when the window comes back to the front. One copy for the whole window, so
 * Settings › Account and the signed-out screen always agree.
 */

export const ACCOUNT_EXTENSION = 'beluga-account';

let current: AccountStatus | undefined;
const listeners = new Set<() => void>();

function set(next: AccountStatus | undefined): void {
  current = next;
  for (const l of listeners) l();
}

/** Ask the daemon again (a daemon without accounts leaves it unknown). */
export async function refreshAccount(client: SocketClient): Promise<AccountStatus | undefined> {
  try {
    const next = (await client.api.account.status()) as AccountStatus;
    set(next);
    return next;
  } catch {
    set(undefined);
    return undefined;
  }
}

/** Take a status an action answered with. */
export function takeAccount(next: unknown): void {
  if (next && typeof next === 'object' && 'signedIn' in next) set(next as AccountStatus);
}

/** The account as this window knows it (undefined until read, or where the daemon keeps none). */
export function useAccount(client: SocketClient): AccountStatus | undefined {
  const value = useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => void listeners.delete(l);
    },
    () => current,
  );
  useEffect(() => {
    void refreshAccount(client);
    const again = (): void => {
      if (document.visibilityState === 'visible') void refreshAccount(client);
    };
    document.addEventListener('visibilitychange', again);
    return () => document.removeEventListener('visibilitychange', again);
  }, [client]);
  return value;
}

/** e2e and the browser stand in for the save and open panels with this (development builds only). */
type Stand = { __belugaAccountFile?: string };

/** Where to save an account file: the Save panel's choice. */
export async function chooseSavePath(name: string): Promise<string | undefined> {
  const stand = (window as unknown as Stand).__belugaAccountFile;
  if (!inApp()) return import.meta.env.DEV ? stand : undefined;
  const [{ save }, { documentDir }] = await Promise.all([import('@tauri-apps/plugin-dialog'), import('@tauri-apps/api/path')]);
  const dir = await documentDir().catch(() => '');
  const file = `${name.replace(/[\\/:*?"<>|]+/g, ' ').trim() || 'My account'}.${ACCOUNT_EXTENSION}`;
  return (await save({ title: 'Save Your Account', defaultPath: dir ? `${dir}/${file}` : file, filters: [{ name: 'Beluga account', extensions: [ACCOUNT_EXTENSION] }] })) ?? undefined;
}

/** An account file to sign in with: the Open panel's choice. */
export async function chooseOpenPath(): Promise<string | undefined> {
  const stand = (window as unknown as Stand).__belugaAccountFile;
  if (!inApp()) return import.meta.env.DEV ? stand : undefined;
  const { open } = await import('@tauri-apps/plugin-dialog');
  const picked = await open({ multiple: false, directory: false, title: 'Sign In with an Account File', filters: [{ name: 'Beluga account', extensions: [ACCOUNT_EXTENSION] }] });
  return typeof picked === 'string' ? picked : undefined;
}

/** The daemon refused a file because it needs a passphrase (or got the wrong one). */
export const asksPassphrase = (message: string): boolean => /passphrase/i.test(message);

/** "3 days ago", "today": when an account was last used or saved. */
export function whenWords(at: number, now = Date.now()): string {
  const days = Math.floor((now - at) / (24 * 60 * 60 * 1000));
  if (days <= 0) return 'today';
  if (days === 1) return 'yesterday';
  if (days < 30) return `${days} days ago`;
  return new Date(at).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}
