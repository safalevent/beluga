import { execFile } from '../../../core/proc.js';
import os from 'node:os';
import type { NamedUsageWindow } from '../../../protocol.js';
import type { UsageUpdate } from '../../usage.js';
import { toMs } from '../claude/usage.js';
import { codexCommand } from '../codex/app-server.js';

/** One of a group's limits, as `agy -p /usage --output-format json` says it. */
interface AgyUsageBucket {
  readonly id?: string;
  /** `5h` or `weekly`. */
  readonly window?: string;
  readonly remaining_fraction?: number;
  /** When it refills; the epoch (1970) for one that was never used. */
  readonly reset_time?: string;
}

/** What `agy -p /usage --output-format json` prints (only the parts read here). */
export interface AgyUsageReply {
  readonly status?: string;
  readonly command?: {
    readonly name?: string;
    readonly data?: { readonly groups?: ReadonlyArray<{ readonly name?: string; readonly buckets?: readonly AgyUsageBucket[] }> };
  };
}

/** Its windows by the names Claude's have, so they read (and translate) the same: 5-hour first, then the week. */
const WINDOWS: ReadonlyArray<readonly [string, string]> = [
  ['5h', '5-hour'],
  ['weekly', 'Weekly'],
];

/** At most this many groups: two windows each, within a provider's six. */
const MAX_GROUPS = 3;

const usedPct = (remaining: number | undefined): number => Math.round((1 - (typeof remaining === 'number' && Number.isFinite(remaining) ? Math.max(0, Math.min(1, remaining)) : 0)) * 100);

/**
 * Antigravity's quota as its own `/usage` command says it: per group of models (its own names,
 * "Gemini Models", "Claude and GPT models"), the 5-hour limit and the weekly one, each with when it
 * refills. Undefined when it names no limit (signed out, or a CLI without `/usage`).
 */
export function fromUsageReply(reply: AgyUsageReply | undefined): UsageUpdate | undefined {
  if (reply?.status !== 'SUCCESS' || reply.command?.name !== 'usage') return undefined;
  const windows: NamedUsageWindow[] = [];
  for (const g of (reply.command.data?.groups ?? []).slice(0, MAX_GROUPS)) {
    const group = g.name?.trim().slice(0, 40);
    if (!group) continue;
    for (const [id, label] of WINDOWS) {
      const b = g.buckets?.find((x) => x.window === id);
      if (!b) continue;
      const resetsAt = toMs(b.reset_time);
      windows.push({ label, group, pct: usedPct(b.remaining_fraction), ...(resetsAt ? { resetsAt } : {}) });
    }
  }
  return windows.length ? { windows } : undefined;
}

export interface QuotaDeps {
  /** The Antigravity CLI's executable. */
  readonly bin: string;
  /** Runs it and gives what it printed (tests: a fake). */
  readonly run?: (bin: string, args: readonly string[]) => Promise<string>;
}

/** How long `/usage` gets: it answers in a few seconds, from your sign-in. */
const USAGE_TIMEOUT_MS = 30_000;

const runAgy = (bin: string, args: readonly string[]): Promise<string> =>
  new Promise((resolve, reject) => {
    const how = codexCommand(bin, args);
    execFile(how.command, [...how.args], { cwd: os.tmpdir(), timeout: USAGE_TIMEOUT_MS, maxBuffer: 1024 * 1024, windowsHide: true, shell: how.shell }, (err, stdout) => (err ? reject(err) : resolve(stdout)));
  });

/**
 * What's left of your Antigravity quota now: its own `/usage` command, headless
 * (`agy -p /usage --output-format json`), one of the ways Google's terms allow Antigravity to be
 * used by other software. It sends no message and opens no conversation, so nothing of your quota
 * is used. Undefined when it can't say (not installed, signed out, an older CLI).
 */
export async function readAgyQuota(deps: QuotaDeps): Promise<UsageUpdate | undefined> {
  try {
    const out = await (deps.run ?? runAgy)(deps.bin, ['-p', '/usage', '--output-format', 'json']);
    return fromUsageReply(JSON.parse(out) as AgyUsageReply);
  } catch {
    return undefined;
  }
}
