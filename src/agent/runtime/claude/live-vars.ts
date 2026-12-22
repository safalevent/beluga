import { randomUUID } from 'node:crypto';
import { mkdirSync, renameSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { VarsChange } from '../../../core/run-vars.js';
import { belugaHome } from '../../../core/home.js';
import { ENV_KEY } from '../../../shared/env-vars.js';
import { dropRunFile, runFilesDir } from './run-file.js';

/** Where a run's commands find what changed since it started; zsh-compat.sh reads it before each one. */
export const LIVE_VARS = 'BELUGA_RUN_VARS';

const quoted = (value: string): string => `'${value.replace(/'/g, `'\\''`)}'`;

/** The change as POSIX sh (zsh and bash alike). */
export function varsScript({ set, unset }: VarsChange): string {
  const lines = [...unset.filter((name) => ENV_KEY.test(name)).map((name) => `unset ${name}`), ...Object.entries(set).filter(([name]) => ENV_KEY.test(name)).map(([name, value]) => `export ${name}=${quoted(value)}`)];
  return lines.length ? `${lines.join('\n')}\n` : '';
}

/**
 * Your variables, kept true for a run that is already open (BLG-1737). Claude Code's environment is
 * fixed as it starts, so what you changed since goes in a file only you can read, brought up to date
 * before each command and removed with the run. Nothing changed: there is no file.
 */
export class LiveVars {
  readonly file: string;
  private written = '';

  constructor(
    private readonly change: () => VarsChange,
    home = belugaHome(),
  ) {
    this.file = path.join(runFilesDir(home), `vars-${process.pid}-${randomUUID()}.sh`);
  }

  /** A file that can't be written leaves the command with the variables it had: never a reason to stop it. */
  refresh(): void {
    try {
      this.write();
    } catch (err) {
      process.stderr.write(`Couldn’t give a run its changed variables: ${err instanceof Error ? err.message : String(err)}\n`);
    }
  }

  private write(): void {
    const script = varsScript(this.change());
    if (script === this.written) return;
    if (!script) this.remove();
    else {
      mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
      // Whole or not at all: a command starting meanwhile never reads half a file.
      const tmp = `${this.file}.tmp`;
      writeFileSync(tmp, script, { mode: 0o600 });
      renameSync(tmp, this.file);
    }
    this.written = script;
  }

  remove(): void {
    dropRunFile(this.file);
  }
}
