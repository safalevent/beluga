import { computerWordFor, fileManagerFor, thisComputerFor, upFirst } from '../../../../src/shared/assistant.js';
import { type KeyPlatform, keyPlatform } from './shortcuts-model.js';

/**
 * The words that name the computer's own parts (BLG-629). The app runs on macOS, Windows and
 * Linux, so Finder, System Settings and the menu bar are a Mac's words only: each here follows the
 * window's platform (keyPlatform; tests pass one in). Pure, no window needed.
 */

/** The file manager: Finder, File Explorer, Files. */
export const fileManager = (p: KeyPlatform = keyPlatform()): string => fileManagerFor(p);

/**
 * The item that shows a file where it is: "Show in Finder", "Show in File Explorer", "Show in
 * Folder" (Linux has no one file manager). With what it shows: "Show Log in Finder", "Show Log in Files".
 */
export const revealLabel = (what?: string, p: KeyPlatform = keyPlatform()): string => (what ? `Show ${what} in ${fileManager(p)}` : p === 'linux' ? 'Show in Folder' : `Show in ${fileManager(p)}`);

/** The item that opens a folder there: "Open in Finder", "Open in File Explorer", "Open Folder". */
export const openFolderLabel = (p: KeyPlatform = keyPlatform()): string => (p === 'linux' ? 'Open Folder' : `Open in ${fileManager(p)}`);

/** A phrase at the start of a sentence: "This Mac", "Your PC". */
export { upFirst };

/** The computer in a sentence: "this Mac", "this PC", "this Linux". */
export const thisComputer = (p: KeyPlatform = keyPlatform()): string => thisComputerFor(p);

/** Settings › Agent › Tests and builds' row, and its search entry: "Take turns on this PC". */
export const takeTurnsLabel = (p: KeyPlatform = keyPlatform()): string => `Take turns on ${thisComputer(p)}`;

/** The computer's own word, for "my Mac" or "the PC": Mac, PC, Linux. */
export const computerWord = (p: KeyPlatform = keyPlatform()): string => computerWordFor(p);

/** Yours in a sentence: "your Mac", "your PC", "your Linux". */
export const yourComputer = (p: KeyPlatform = keyPlatform()): string => `your ${computerWord(p)}`;

/** The same in a Title Case label ("Delete from This PC…"): Mac, PC, Linux. */
export const computerTitle = (p: KeyPlatform = keyPlatform()): string => upFirst(computerWord(p));

/** The system's settings app: System Settings on a Mac, Settings elsewhere. */
export const systemSettingsName = (p: KeyPlatform = keyPlatform()): string => (p === 'mac' ? 'System Settings' : 'Settings');

/** The system by name: macOS, Windows, Linux. */
export const osName = (p: KeyPlatform = keyPlatform()): string => (p === 'mac' ? 'macOS' : p === 'windows' ? 'Windows' : 'Linux');

/** Where the whale sits: the Menu Bar on a Mac, the System Tray elsewhere (a title; lower-case it in a sentence). */
export const trayName = (p: KeyPlatform = keyPlatform()): string => (p === 'mac' ? 'Menu Bar' : 'System Tray');

/** Where the app's icon and its badge sit: the Dock, the taskbar, the dock. */
export const dockName = (p: KeyPlatform = keyPlatform()): string => (p === 'mac' ? 'Dock' : p === 'windows' ? 'taskbar' : 'dock');

/** The Return key as the keyboard names it: Return on a Mac, Enter elsewhere. */
export const returnName = (p: KeyPlatform = keyPlatform()): string => (p === 'mac' ? 'Return' : 'Enter');

/** The main modifier and Return in words: "⌘Return" ("⌘ Return" with a space), "Ctrl+Enter". */
export const cmdReturn = (space = '', p: KeyPlatform = keyPlatform()): string => (p === 'mac' ? `⌘${space}Return` : 'Ctrl+Enter');

/** Where Beluga's notifications are allowed. */
export const notificationSettings = (p: KeyPlatform = keyPlatform()): string =>
  p === 'mac' ? 'System Settings › Notifications' : p === 'windows' ? 'Settings › System › Notifications' : 'your desktop’s notification settings';

/** Where Beluga is let use the camera. */
export const cameraSettings = (p: KeyPlatform = keyPlatform()): string =>
  p === 'mac' ? 'System Settings › Privacy & Security › Camera' : p === 'windows' ? 'Settings › Privacy & security › Camera' : 'your desktop’s privacy settings';

/** What to check when sharing the screen fails: only macOS asks for Screen Recording. */
export const screenShareHint = (p: KeyPlatform = keyPlatform()): string => (p === 'mac' ? ' Check Screen Recording in System Settings › Privacy & Security.' : '');

/** Faster than anyone picks Cancel: the share was refused before a picker could show. */
export const PICKER_NEVER_SHOWN_MS = 400;

/**
 * What a failed screen share says, or nothing when you cancelled the picker. On Windows and Linux
 * a refusal faster than anyone can cancel means no picker came up: that says so, never nothing.
 */
export const screenShareProblem = (name: string, ms: number, p: KeyPlatform = keyPlatform()): string | undefined => {
  if (name === 'NotAllowedError' && p !== 'mac' && ms < PICKER_NEVER_SHOWN_MS) return `${osName(p)} didn’t open the screen picker, so nothing is shared.`;
  if (name === 'NotAllowedError' || name === 'AbortError') return undefined;
  return `Couldn’t share your screen.${screenShareHint(p)}`;
};

/** Where Beluga is let use the microphone. */
export const microphoneSettings = (p: KeyPlatform = keyPlatform()): string =>
  p === 'mac' ? 'System Settings › Privacy & Security › Microphone' : p === 'windows' ? 'Settings › Privacy & security › Microphone' : 'your desktop’s privacy settings';
