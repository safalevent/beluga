/**
 * Which microphone and speaker a call uses when you picked none ("Same as Windows").
 *
 * Windows has two defaults: the default device (music, videos) and the default communications
 * device (calls). WebView2 (Chromium) plays to the first unless asked for the second by its id,
 * 'communications'. So on Windows a call asks for the communications device, as other call apps
 * do; a headset set for calls is then used for calls. macOS and Linux have one default: nothing
 * is asked for there.
 */

import type { KeyPlatform } from '../lib/shortcuts-model.js';

/** Chromium's id for Windows' default communications device (eCommunications). */
export const COMMUNICATIONS = 'communications';

/** The device a call asks for: the one you picked, else on Windows the communications one, else none (the system's own). */
export function callDevice(picked: string | undefined, platform: KeyPlatform): string | undefined {
  if (picked) return picked;
  return platform === 'windows' ? COMMUNICATIONS : undefined;
}
