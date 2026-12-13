import { cameraSettings, microphoneSettings } from '../lib/os-words.js';
import { type KeyPlatform, keyPlatform } from '../lib/shortcuts-model.js';

/**
 * What a failed camera, microphone or screen request says, and what the daemon log keeps about it
 * (diagnostics.windowMedia). Before this, every camera failure said "allow it in Settings", and a
 * screen share refused after the picker showed said nothing at all, so a Windows tester had no
 * error to send (BLG-1190). Pure: tests pass the platform in.
 */

export type MediaKind = 'camera' | 'microphone' | 'screen';

/** A failed getUserMedia or getDisplayMedia, as the daemon log keeps it. */
export interface MediaFailure {
  readonly kind: MediaKind;
  readonly name: string;
  readonly message: string;
  readonly ms: number;
}

/** The limits diagnostics.windowMedia takes. */
export const MEDIA_NAME_MAX = 100;
export const MEDIA_MESSAGE_MAX = 500;

/** The error's name and message (a DOMException, an Error, or anything thrown), cut to fit. */
export function mediaFailure(kind: MediaKind, err: unknown, ms: number): MediaFailure {
  const o = typeof err === 'object' && err !== null ? (err as { readonly name?: unknown; readonly message?: unknown }) : undefined;
  const name = typeof o?.name === 'string' ? o.name : 'Error';
  const message = typeof o?.message === 'string' ? o.message : String(err);
  return {
    kind,
    name: (name || 'Error').slice(0, MEDIA_NAME_MAX),
    message: message.slice(0, MEDIA_MESSAGE_MAX),
    ms: Math.max(0, Math.min(86_400_000, Math.round(ms))),
  };
}

/** The camera asked for at first was more than this one can do: ask again for any camera. */
export const retryAnyCamera = (name: string): boolean => name === 'OverconstrainedError';

/** What the call says when the camera didn't turn on, by the error's name. */
export function cameraProblem(name: string, p: KeyPlatform = keyPlatform()): string {
  switch (name) {
    case 'NotAllowedError':
    case 'SecurityError':
      return `Beluga can’t use your camera. Allow it in ${cameraSettings(p)}.`;
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'Beluga found no camera. Check it’s plugged in, then try again.';
    case 'NotReadableError':
    case 'AbortError':
      return 'Your camera didn’t start. Another app may be using it: close that app, then try again.';
    default:
      return `Your camera didn’t start (${name}).`;
  }
}

/** What the call says when the microphone didn't open, by the error's name. */
export function microphoneProblem(name: string, p: KeyPlatform = keyPlatform()): string {
  switch (name) {
    case 'NotFoundError':
    case 'OverconstrainedError':
      return 'Beluga found no microphone. Check it’s plugged in, then pick it again.';
    case 'NotReadableError':
    case 'AbortError':
      return 'Your microphone didn’t start. Another app may be using it: close that app, then pick it again.';
    default:
      return `Beluga can’t hear your microphone. Allow it in ${microphoneSettings(p)}.`;
  }
}
