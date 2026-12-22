/** Limits on .env files sent to a computer (BLG-800): one file, and how many at once. Browser-safe. */
export const MAX_ENV_SEND_BYTES = 256 * 1024;
export const MAX_ENV_SEND_FILES = 32;

/** An ask in your app: these env files, by name, for a worktree on that computer. */
export interface EnvSendAsk {
  readonly id: string;
  readonly machineId: string;
  readonly machineName: string;
  /** The worktrees on the computer waiting (one ask per computer and project). */
  readonly workspaceIds: readonly string[];
  /** This Mac's project the files come from. */
  readonly projectId: string;
  readonly projectName: string;
  readonly files: readonly string[];
  /** That computer is a factory: its other members can read what is sent. */
  readonly shared?: true;
  readonly at: number;
}

export type EnvSendChoice = 'once' | 'always' | 'never';

/** A project whose env files go to your computers without asking (Settings takes it back). */
export interface EnvSendAlways {
  readonly root: string;
  readonly name: string;
  readonly at: number;
  /** Said for this factory only (none: for your own computers). A yes for one never counts for the other. */
  readonly factory?: { readonly id: string; readonly name: string };
}

/** What became of a worktree's .env files, as the app tells the factory that asked: names only. */
export interface EnvOffer {
  /** `none`: nothing to send (no such project here, or that worktree has them all); `asked`: you're being asked. */
  readonly state: 'none' | 'asked' | 'done';
  readonly sent: readonly string[];
  readonly missing: readonly string[];
}

