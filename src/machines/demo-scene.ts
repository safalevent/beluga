import { existsSync } from 'node:fs';
import path from 'node:path';
import { belugaEnv } from '../core/beluga-env.js';
import { belugaHome } from '../core/home.js';
import { DEMO_PC, type OneYouScene } from './demo.js';
import type { UpdateAnswer } from './versions.js';

/**
 * BELUGA_DEMO_SCENE=one-you (BLG-1351): one you on every device in the demo. Your MacBook Air is a
 * peer that asked for work here, a message waits for the build-box, and this Beluga was copied from
 * another Mac (src/demo.ts seedDemoOneYou). The build-box goes offline once `demo-offline` is in the
 * demo's home: an e2e spec writes it after opening its conversation, as when a computer sleeps.
 */
export const oneYouScene = (): boolean => belugaEnv('DEMO_SCENE') === 'one-you';

export const DEMO_OFFLINE_FILE = 'demo-offline';
/** Your Windows PC runs an older Beluga once `demo-pc-older` is in the demo's home (BLG-1433): Update It plays out there. */
export const DEMO_PC_OLDER_FILE = 'demo-pc-older';

/** When Update It was asked of the demo's PC (it plays out from then). */
let pcUpdateAt: number | undefined;

/** The scene as it is now, for demoMachines; undefined outside it. */
export function oneYouNow(): OneYouScene | undefined {
  if (!oneYouScene()) return undefined;
  const older = existsSync(path.join(belugaHome(), DEMO_PC_OLDER_FILE));
  return { offline: existsSync(path.join(belugaHome(), DEMO_OFFLINE_FILE)), ...(older ? { pcOlder: true, ...(pcUpdateAt !== undefined ? { pcUpdateAt } : {}) } : {}) };
}

/** Update It on a demo device: the PC on an older Beluga starts its update; anything else has none to do. */
export function demoUpdate(id: string, now = Date.now()): UpdateAnswer {
  const scene = oneYouNow();
  if (id !== DEMO_PC || !scene?.pcOlder) return { state: 'unsupported', running: [], message: 'That computer is up to date.' };
  pcUpdateAt ??= now;
  return { state: 'updating', running: [], message: 'Kayra’s PC is updating; it’s back in a minute.' };
}
