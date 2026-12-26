import { AsyncLocalStorage } from 'node:async_hooks';
import type { AskedBy } from '../shared/asked-by.js';
import { outsideRun } from './acting-run.js';

/**
 * Which client's request the core is working on right now (kept across awaits), so what it
 * causes (going somewhere, a message on screen) reaches that client and not every screen.
 */
const current = new AsyncLocalStorage<string>();

export const runAsClient = <T>(clientId: string, fn: () => T): T => current.run(clientId, fn);

/** The client whose request is being handled, or undefined for things that just happen (a friend's message). */
export const currentClient = (): string | undefined => current.getStore();

/** The phone's link calls as `phone:<device>` (companion/host.ts): whether this request is the phone's. */
export const fromPhone = (): boolean => currentClient()?.startsWith('phone:') ?? false;

/** Your app on another computer driving this one (daemon/clients.ts, BLG-803): whether this request is its. */
export const fromMachine = (): boolean => currentClient()?.startsWith('machine:') ?? false;

/**
 * Which of your devices the request came from, when it came over a device link (BLG-1340): the
 * daemon's door sets it from the link's certificate, never from what the caller sends. Work made
 * while handling it remembers it (WorkspaceRecord.askedBy, Plan.askedBy, Sentinel.askedBy).
 */
const asker = new AsyncLocalStorage<AskedBy | undefined>();

/** A run (core/acting-run.ts) isn't the asker of what is done for someone it names. */
export const runAsAsker = <T>(by: AskedBy | undefined, fn: () => T): T => asker.run(by, () => outsideRun(fn));

/**
 * On a factory: the asker of what a run does that acts for no one member. No member has this id, so it is
 * refused as a stranger is. Undefined would be the factory's own terminal, which may do anything.
 */
export const NOBODY: AskedBy = { kind: 'member', id: 'nobody', name: '' };

/** The device that asked for what is being handled now, or undefined (this computer's own screens, or nothing asked). */
export const currentAsker = (): AskedBy | undefined => asker.getStore();

/** Whose the work being made now is: the asker, when that is somebody. */
export const currentMaker = (): AskedBy | undefined => (currentAsker()?.id === NOBODY.id ? undefined : currentAsker());
