import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { type UpdateStatus, type UpdateStep, UPDATE_CHUNK_BYTES } from '../shared/factory-update.js';

/**
 * On the factory (BLG-1651): an admin's update, one step at a time. The latest stable release runs
 * `beluga update`; a file from the admin's Mac comes in pieces, is checked (size and SHA-256), and is
 * installed by the install.sh that came with it, for the factory's own user: no sudo when Beluga is in
 * that user's folder (as install.sh and `beluga factory setup` put it). When it isn't, the files stay
 * there and the admin gets the one command to run. The status is kept in a file, so the Beluga that
 * starts after the restart still says how it went.
 */

export interface UpdatePorts {
  /** Where uploads and the status file go (in the factory's home). */
  readonly dir: string;
  /** This install's folder (BELUGA_SERVER_ROOT); undefined: not a server install, it can't update itself. */
  readonly serverRoot?: string;
  readonly version: string;
  readonly channel: 'stable' | 'pre';
  /** Whether this user may write to a folder. */
  readonly writable: (dir: string) => boolean;
  /** How many runs go on now. */
  readonly running: () => number;
  /** Hold new work (why), or let it go. */
  readonly hold: (why: string | undefined) => void;
  /** Start a command that outlives this Beluga (it restarts it), its output to `log`. */
  readonly detached: (command: string, args: readonly string[], env: Readonly<Record<string, string>>, log: string) => Promise<void> | void;
  /** `beluga update` (the stable release); undefined: this install can't. */
  readonly stable?: () => void;
  readonly now?: () => number;
}

interface Saved {
  readonly state: UpdateStatus['state'];
  readonly words: string;
  readonly from?: string;
  readonly command?: string;
  readonly at: number;
}

interface Upload {
  readonly id: string;
  readonly name: string;
  readonly size: number;
  readonly sha256: string;
  received: number;
}

export const HOLD_WORDS = 'Waiting: Beluga is updating on this factory; it goes on in a minute';

const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

export class FactoryUpdateHere {
  private upload?: Upload;

  constructor(private readonly p: UpdatePorts) {}

  private get statusFile(): string {
    return path.join(this.p.dir, 'update-status.json');
  }

  private save(s: Omit<Saved, 'at'>): UpdateStatus {
    mkdirSync(this.p.dir, { recursive: true, mode: 0o700 });
    writeFileSync(this.statusFile, `${JSON.stringify({ ...s, at: this.p.now?.() ?? Date.now() })}\n`, { mode: 0o600 });
    return this.status();
  }

  private saved(): Saved | undefined {
    try {
      return JSON.parse(readFileSync(this.statusFile, 'utf8')) as Saved;
    } catch {
      return undefined;
    }
  }

  /** How it stands: after a restart, `restarting` reads as done (with the new version) or as not taken. */
  status(): UpdateStatus {
    const s = this.saved();
    const version = this.p.version;
    if (this.upload) return { state: 'sending', words: 'Receiving the file…', version, progress: this.upload.received / this.upload.size };
    if (!s) return { state: 'idle', words: `Beluga ${version} runs there.`, version };
    if (s.state === 'restarting' || s.state === 'installing') {
      const stale = (this.p.now?.() ?? Date.now()) - s.at > 5 * 60_000;
      if (s.from && s.from !== version) return { state: 'done', words: `Updated: Beluga ${version} runs there now (it was ${s.from}).`, version, from: s.from };
      if (stale) return { state: 'failed', words: `It still runs Beluga ${version}: the update didn’t take. Its log is ${path.join(this.p.dir, 'update.log')}.`, version, ...(s.from ? { from: s.from } : {}) };
    }
    return { state: s.state, words: s.words, version, ...(s.from ? { from: s.from } : {}), ...(s.command ? { command: s.command } : {}) };
  }

  async step(step: UpdateStep): Promise<UpdateStatus | { readonly id: string }> {
    switch (step.kind) {
      case 'status':
        return this.status();
      case 'stable':
        return this.stable();
      case 'begin':
        return this.begin(step);
      case 'chunk':
        return this.chunk(step.id, step.offset, step.data);
      case 'finish':
        return this.finish(step.id);
      default:
        throw new Error('That step runs on the admin’s Mac, not on the factory.');
    }
  }

  /** Nothing new starts while it updates; with runs going on, it says so instead. */
  private ready(): string | undefined {
    const n = this.p.running();
    return n > 0 ? `${n} run${n === 1 ? '' : 's'} go${n === 1 ? 'es' : ''} on there now. Update when ${n === 1 ? 'it ends' : 'they end'}, or stop ${n === 1 ? 'it' : 'them'} first.` : undefined;
  }

  private stable(): UpdateStatus {
    const busy = this.ready();
    if (busy) return { state: 'failed', words: busy, version: this.p.version };
    if (!this.p.stable) return this.save({ state: 'failed', words: 'This Beluga isn’t a server install, so it can’t update itself. Update it the way it was installed.' });
    this.p.hold(HOLD_WORDS);
    try {
      this.p.stable();
    } catch (err) {
      this.p.hold(undefined);
      return this.save({ state: 'failed', words: `The update didn’t start: ${err instanceof Error ? err.message : String(err)}` });
    }
    return this.save({ state: 'restarting', words: 'Installing the latest release; Beluga there restarts by itself.', from: this.p.version });
  }

  private folder(id: string): string {
    return path.join(this.p.dir, 'updates', id);
  }

  private begin(step: Extract<UpdateStep, { kind: 'begin' }>): { readonly id: string } {
    if (!this.p.serverRoot) throw new Error('This Beluga isn’t a server install: a server file can’t replace it. Update it the way it was installed.');
    const busy = this.ready();
    if (busy) throw new Error(busy);
    const id = randomBytes(8).toString('hex');
    rmSync(path.join(this.p.dir, 'updates'), { recursive: true, force: true });
    mkdirSync(this.folder(id), { recursive: true, mode: 0o700 });
    writeFileSync(path.join(this.folder(id), 'install.sh'), step.installer, { mode: 0o700 });
    writeFileSync(path.join(this.folder(id), step.name), '', { mode: 0o600 });
    this.upload = { id, name: step.name, size: step.size, sha256: step.sha256, received: 0 };
    return { id };
  }

  private current(id: string): Upload {
    if (this.upload?.id !== id) throw new Error('That upload isn’t open any more: send the file again.');
    return this.upload;
  }

  private chunk(id: string, offset: number, data: string): UpdateStatus {
    const u = this.current(id);
    if (offset !== u.received) throw new Error(`Pieces came out of order (expected ${u.received}, got ${offset}): send the file again.`);
    const bytes = Buffer.from(data, 'base64');
    if (bytes.length === 0 || bytes.length > UPDATE_CHUNK_BYTES || u.received + bytes.length > u.size) throw new Error('A piece doesn’t fit the file’s size: send the file again.');
    appendFileSync(path.join(this.folder(id), u.name), bytes);
    u.received += bytes.length;
    return this.status();
  }

  private async finish(id: string): Promise<UpdateStatus> {
    const u = this.current(id);
    this.upload = undefined;
    const file = path.join(this.folder(id), u.name);
    const hash = createHash('sha256').update(readFileSync(file)).digest('hex');
    if (statSync(file).size !== u.size || hash !== u.sha256) {
      rmSync(this.folder(id), { recursive: true, force: true });
      return this.save({ state: 'failed', words: 'The file that came isn’t the one sent (its checksum differs). Nothing changed: send it again.' });
    }
    const root = this.p.serverRoot!;
    const env = { BELUGA_CHANNEL: this.p.channel, BELUGA_HOME: path.dirname(root) };
    const installer = path.join(this.folder(id), 'install.sh');
    // In this user's own folder: install.sh swaps it and restarts Beluga, no sudo.
    if (!this.p.writable(path.dirname(root))) {
      const command = `sudo env BELUGA_CHANNEL=${this.p.channel} BELUGA_HOME=${quote(path.dirname(root))} sh ${quote(installer)} ${quote(file)}`;
      return this.save({ state: 'needsSudo', words: `Beluga there is in ${path.dirname(root)}, which only the administrator may change. Run this in a terminal there; the file is already there.`, command });
    }
    const busy = this.ready();
    if (busy) return this.save({ state: 'failed', words: busy });
    this.p.hold(HOLD_WORDS);
    try {
      await this.p.detached('sh', [installer, file], env, path.join(this.p.dir, 'update.log'));
      // Should it not restart (install.sh failed), new work goes on after a while all the same.
      setTimeout(() => this.p.hold(undefined), 5 * 60_000).unref?.();
    } catch (err) {
      this.p.hold(undefined);
      return this.save({ state: 'failed', words: `The install didn’t start: ${err instanceof Error ? err.message : String(err)}` });
    }
    return this.save({ state: 'restarting', words: 'Installing it; Beluga there restarts by itself on the new version.', from: this.p.version });
  }
}

/**
 * Start the install so it outlives this Beluga: under systemd, in a unit of its own (stopping Beluga's
 * service would end anything in its group), else on its own session. Its output goes to `log`.
 */
export async function detachedRun(command: string, args: readonly string[], env: Readonly<Record<string, string>>, log: string): Promise<void> {
  const { spawn, spawnSync } = await import('node:child_process');
  const { closeSync, openSync } = await import('node:fs');
  const logged = ['-c', `exec "$0" "$@" >> ${quote(log)} 2>&1`, command, ...args];
  if (process.platform === 'linux' && process.env.INVOCATION_ID && (process.getuid?.() ?? 0) !== 0) {
    const keep = ['PATH', 'HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'].flatMap((k) => (process.env[k] ? [`--setenv=${k}=${process.env[k]}`] : []));
    const sets = Object.entries(env).map(([k, v]) => `--setenv=${k}=${v}`);
    const r = spawnSync('systemd-run', ['--user', '--collect', '--quiet', `--unit=beluga-update-${Date.now()}`, ...keep, ...sets, '--', 'sh', ...logged], { windowsHide: true, stdio: 'ignore', timeout: 15_000 });
    if (r.status === 0) return;
  }
  const fd = openSync(log, 'a');
  const child = spawn('sh', logged, { windowsHide: true, detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, ...env } });
  closeSync(fd);
  child.unref();
}
