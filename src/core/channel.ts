import os from 'node:os';
import path from 'node:path';
import { isPathInside } from '../shared/os-path.js';
import { belugaEnv } from './beluga-env.js';

/**
 * The release channel this Beluga runs as (BLG-1649): Beluga Pre (BELUGA_CHANNEL=pre, set by the
 * Pre app and the Pre server bundle) lives beside Beluga with its own home (~/.beluga-pre), its own
 * links (beluga-pre://) and its own service names, so the two never see each other's work.
 */
export type Channel = 'stable' | 'pre';

export const belugaChannel = (env: NodeJS.ProcessEnv = process.env): Channel => (belugaEnv('CHANNEL', env) === 'pre' ? 'pre' : 'stable');

/** The home folder's name: .beluga, or .beluga-pre. */
export const homeName = (channel: Channel = belugaChannel()): string => (channel === 'pre' ? '.beluga-pre' : '.beluga');

/** The scheme of links this Beluga makes (beluga://, or beluga-pre:// so a click opens the Pre app). */
export const linkScheme = (channel: Channel = belugaChannel()): string => (channel === 'pre' ? 'beluga-pre://' : 'beluga://');

/** A link of either channel, read as beluga:// (shared/codes.ts). */
export { asBelugaLink } from '../shared/codes.js';

/**
 * The other channel's home folders: their worktrees are that app's work, never "made outside Beluga"
 * here, though `git worktree list` in a shared project shows them (friction 30).
 */
export const otherChannelHomes = (channel: Channel = belugaChannel(), userHome: string = os.homedir()): readonly string[] =>
  // .beluga-dev-builds: Beluga Dev's homes, one per worktree of this repo (scripts/win-build.mjs).
  (channel === 'pre' ? ['.beluga', '.klaud', '.klaude'] : [homeName('pre'), '.beluga-dev-builds']).map((n) => path.join(userHome, n));

/** On Windows, another drive's folder for worktrees, named as the home is: E:\.beluga\workspaces (workspaces/manager.ts). */
export const driveWorkspaces = (drive: string, home: string = homeName()): string => path.win32.join(drive, home, 'workspaces');

/** Whether a folder is inside the other channel's home, or its folder on another drive (git on Windows writes its worktrees' paths with "/", a home there has "\"). */
export const inOtherChannel = (dir: string, homes: readonly string[] = otherChannelHomes()): boolean => {
  const drive = /^[a-z]:[\\/]/i.exec(dir)?.[0];
  return homes.some((h) => isPathInside(dir, h) || (drive !== undefined && isPathInside(dir, driveWorkspaces(drive, path.win32.basename(h)))));
};
