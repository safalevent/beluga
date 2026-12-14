import { formatBytes } from './format.js';

/**
 * Big file transfers (BLG-1294): there is no size limit, only tiers of how clearly you say yes.
 * Browser-safe: the daemon decides with it, and the screens draw the prompt with it.
 *
 * - quiet: under the path's old limit, it comes without a prompt, as it always did.
 * - ask: over that, up to 2 GB: one clear prompt (Allow once, Always from this person, Decline).
 * - strong: over 2 GB: you type the size to confirm; the confirm is never focused, Enter never confirms.
 * - huge: over 5 GB: as strong, with a second line of warning.
 * "Always from this person" and an explicit ask in your message cover only up to 2 GB.
 */

export const GB = 1024 ** 3;
export const MB = 1024 ** 2;

/** Above this, a typed confirm. */
export const STRONG_OVER_BYTES = 2 * GB;
/** Above this, a second warning line too. */
export const HUGE_OVER_BYTES = 5 * GB;

/** Where each path asked nothing before (its old limit): still nothing below it. */
export const QUIET_BYTES = {
  /** get_file and the files of a friend's result (the gateway's old per-file limit). */
  get_file: 32 * MB,
  /** get_peer_file: the room's old download limit (you asked for it yourself). */
  get_peer_file: 200 * MB,
  /** send_file from someone you trust (the old auto-accept size). */
  send_file: 50 * MB,
} as const;
export type TransferPath = keyof typeof QUIET_BYTES;

export type TransferTier = 'quiet' | 'ask' | 'strong' | 'huge';

export function transferTier(size: number, quiet: number): TransferTier {
  if (size > HUGE_OVER_BYTES) return 'huge';
  if (size > STRONG_OVER_BYTES) return 'strong';
  return size > quiet ? 'ask' : 'quiet';
}

/** A big tier: typed confirm, no Always, no skipping the prompt. */
export const isBigTier = (tier: TransferTier): boolean => tier === 'strong' || tier === 'huge';

export interface TransferDecisionInput {
  readonly size: number;
  readonly quiet: number;
  /** Your own message asked for this file (see askedForFile). */
  readonly explicitAsk?: boolean;
  /** You said "Always from this person" before. */
  readonly alwaysFrom?: boolean;
  /** Ask even under the quiet line (a file from someone you don't trust). */
  readonly alwaysAsk?: boolean;
}

/** 'go': it comes now; 'ask': you see the prompt first. */
export function decideTransfer(input: TransferDecisionInput): 'go' | 'ask' {
  const tier = transferTier(input.size, input.alwaysAsk ? -1 : input.quiet);
  if (tier === 'quiet') return 'go';
  if (isBigTier(tier)) return 'ask';
  return input.explicitAsk || input.alwaysFrom ? 'go' : 'ask';
}

/** Whether "Always from this person" is offered (and honoured) at this tier. */
export const offersAlways = (tier: TransferTier): boolean => !isBigTier(tier);

/** The confirm button: it names the action and the size. "Transmit 71 MB file", "Transmit 140 MB in 3 files". */
export function transmitLabel(size: number, files = 1): string {
  return files > 1 ? `Transmit ${formatBytes(size)} in ${files} files` : `Transmit ${formatBytes(size)} file`;
}

/** What you type to confirm a big tier: the size as it's shown ("2.4 GB"). */
export const confirmPhrase = (size: number): string => formatBytes(size);

/** The typed text matches (spaces and case don't matter). */
export function typedConfirmOk(typed: string, size: number): boolean {
  const norm = (s: string): string => s.toLowerCase().replace(/\s+/g, '');
  return norm(typed) !== '' && norm(typed) === norm(confirmPhrase(size));
}

/** A rough time: "about 3 min", "about 40 s". */
export function formatEta(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds < 0) return 'a while';
  if (seconds < 60) return `about ${Math.max(1, Math.round(seconds))} s`;
  if (seconds < 3600) return `about ${Math.round(seconds / 60)} min`;
  const h = Math.floor(seconds / 3600);
  const m = Math.round((seconds % 3600) / 60);
  return `about ${h} h${m ? ` ${m} min` : ''}`;
}

/** Speed for an estimate before any byte moved (a modest link). */
export const ASSUMED_BYTES_PER_SEC = 5 * MB;

/** "71 MB of 120 MB · 4 MB/s · about 12 s left" */
export function progressLine(received: number, total: number, bytesPerSec: number): string {
  const parts = [`${formatBytes(received)} of ${formatBytes(total)}`];
  if (bytesPerSec > 0) parts.push(`${formatBytes(bytesPerSec)}/s`, `${formatEta((total - received) / bytesPerSec)} left`);
  return parts.join(' · ');
}

/** "needs 72 MB, 40 MB free" */
export const diskShortLine = (needed: number, free: number): string => `needs ${formatBytes(needed)}, ${formatBytes(free)} free`;

const FETCH_WORDS = /\b(get|send|fetch|download|grab|copy|pull|bring|transfer|share|give)\b/;

/**
 * Your own message asked for this file: it names it (its name, its stem, or its kind like "zip")
 * and says to fetch it ("get me the build zip"). Read from your message, never from the agent's words.
 */
export function askedForFile(message: string | undefined, fileName: string): boolean {
  if (!message) return false;
  const text = message.toLowerCase();
  if (!FETCH_WORDS.test(text)) return false;
  const name = fileName.toLowerCase().split(/[\\/]/).pop() ?? '';
  if (!name) return false;
  const dot = name.lastIndexOf('.');
  const stem = dot > 0 ? name.slice(0, dot) : name;
  const ext = dot > 0 ? name.slice(dot + 1) : '';
  if (text.includes(name)) return true;
  if (stem.length >= 3 && text.includes(stem)) return true;
  return ext.length >= 2 && new RegExp(`\\b${ext.replace(/[^a-z0-9]/g, '')}\\b`).test(text);
}
