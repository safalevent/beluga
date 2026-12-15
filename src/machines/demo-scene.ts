import { existsSync } from 'node:fs';
import path from 'node:path';
import { belugaEnv } from '../core/beluga-env.js';
import { belugaHome } from '../core/home.js';
import type { OneYouScene } from './demo.js';

/**
 * BELUGA_DEMO_SCENE=one-you (BLG-1351): one you on every device in the demo. Your MacBook Air is a
 * peer that asked for work here, a message waits for the build-box, and this Beluga was copied from
 * another Mac (src/demo.ts seedDemoOneYou). The build-box goes offline once `demo-offline` is in the
 * demo's home: an e2e spec writes it after opening its conversation, as when a computer sleeps.
 */
export const oneYouScene = (): boolean => belugaEnv('DEMO_SCENE') === 'one-you';

export const DEMO_OFFLINE_FILE = 'demo-offline';

/** The scene as it is now, for demoMachines; undefined outside it. */
export function oneYouNow(): OneYouScene | undefined {
  return oneYouScene() ? { offline: existsSync(path.join(belugaHome(), DEMO_OFFLINE_FILE)) } : undefined;
}
