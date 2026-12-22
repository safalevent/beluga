import { z } from 'zod';

/**
 * Updating Beluga on a factory from an admin's app (BLG-1651): to the latest stable release, or to a
 * Linux server file `npm run build:pre` made on the admin's Mac, sent over the factory link in pieces.
 * One method, `factory.update`, takes one step at a time. Pure and browser-safe.
 */

/** A piece of the file, before base64: 512 KiB keeps every frame small. */
export const UPDATE_CHUNK_BYTES = 512 * 1024;
/** No server file is this big (they are about 60 MB). */
export const UPDATE_MAX_BYTES = 400 * 1024 * 1024;

const Sha256 = z.string().regex(/^[0-9a-f]{64}$/);
const UploadId = z.string().regex(/^[0-9a-f]{16}$/);

export const UpdateStep = z.discriminatedUnion('kind', [
  /** Which release is the latest, and whether it is newer than what runs there. Changes nothing. */
  z.object({ kind: z.literal('check') }).strict(),
  /** The latest stable release, when it is newer (`beluga update` there). */
  z.object({ kind: z.literal('stable') }).strict(),
  /** How the update stands. */
  z.object({ kind: z.literal('status') }).strict(),
  /** On the admin's Mac only: the server files build:pre made in this Mac's projects, newest first. */
  z.object({ kind: z.literal('builds') }).strict(),
  /** On the admin's Mac only: send this file (one of `builds`) and install it there. */
  z.object({ kind: z.literal('file'), path: z.string().min(1).max(1000) }).strict(),
  /** On the factory: a file is coming (its size and SHA-256, and the install.sh beside it). */
  z.object({ kind: z.literal('begin'), name: z.string().regex(/^beluga-server[\w.-]*\.tar\.gz$/).max(120), size: z.number().int().positive().max(UPDATE_MAX_BYTES), sha256: Sha256, installer: z.string().min(1).max(60_000) }).strict(),
  z.object({ kind: z.literal('chunk'), id: UploadId, offset: z.number().int().nonnegative(), data: z.string().max(Math.ceil(UPDATE_CHUNK_BYTES / 3) * 4 + 4) }).strict(),
  /** The last piece is in: check it and install it. */
  z.object({ kind: z.literal('finish'), id: UploadId }).strict(),
]);
export type UpdateStep = z.infer<typeof UpdateStep>;

export const UPDATE_STATES = ['idle', 'sending', 'installing', 'restarting', 'done', 'failed', 'needsSudo'] as const;
export type UpdateState = (typeof UPDATE_STATES)[number];

export interface UpdateStatus {
  readonly state: UpdateState;
  /** In plain words, for the sheet. */
  readonly words: string;
  /** The version running there now. */
  readonly version?: string;
  /** The version it had when the update started. */
  readonly from?: string;
  /** The latest release on GitHub, and whether it is newer than what runs there (`check`). */
  readonly latest?: string;
  readonly newer?: boolean;
  /** Sending: how much went, 0 to 1. */
  readonly progress?: number;
  /** needsSudo: the command an admin runs in a terminal there. */
  readonly command?: string;
}

/** A server file build:pre (or build-server) made. */
export interface ServerBuild {
  readonly path: string;
  readonly name: string;
  readonly size: number;
  readonly at: number;
  readonly channel: 'stable' | 'pre';
  readonly arch: 'x64' | 'arm64';
}

/** What a server file's name says: its channel and its arch; undefined: not a Linux server file. */
export function buildOf(name: string): Pick<ServerBuild, 'channel' | 'arch'> | undefined {
  const m = /^beluga-server(-pre)?-linux-(x64|arm64)\.tar\.gz$/.exec(name);
  return m ? { channel: m[1] ? 'pre' : 'stable', arch: m[2] as 'x64' | 'arm64' } : undefined;
}
