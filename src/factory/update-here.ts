import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, mkdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { newer, releaseOf } from './release-check.js';
import { INSTALL_URL } from '../shared/install-line.js';
import { type UpdateStatus, type UpdateStep, UPDATE_CHUNK_BYTES } from '../shared/factory-update.js';

/**
 * On the factory (BLG-1651): an update, one step at a time, by an admin or by itself (auto-update.ts).
 * The latest stable release runs `beluga update`, only when it is newer than what runs; a file from the admin's Mac comes in pieces, is checked (size and SHA-256), and is
 * installed by the install.sh that came with it, for the factory's own user: no sudo when Beluga is in
 * that user's folder (as install.sh and `beluga factory setup` put it). When it isn't, the files stay
 * there and the admin gets the one command to run. The status is kept in a file, so the Beluga that
 * starts after the restart still says how it went. An update that ends without a restart lets new work
 * go on and says why (the install's exit code and last line are kept beside its log).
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
  /** What an update would stop, in words ("2 agents working"); none: nothing runs. */
  readonly running: () => Promise<readonly string[]>;
  /** The latest release on GitHub (3.15.0); undefined: GitHub didn't say. */
  readonly latest: () => Promise<string | undefined>;
  /** Hold new work (why), or let it go. */
  readonly hold: (why: string | undefined) => void;
  /** Start a command that outlives this Beluga (it restarts it), its output to `log`, its exit code to `log`.exit. */
  readonly detached: (command: string, args: readonly string[], env: Readonly<Record<string, string>>, log: string) => Promise<void> | void;
  /** Tell the admins how an update nobody watches ended. */
  readonly notify?: (text: string) => void;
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

/** Longer than any install takes, a slow download with it. */
const GIVE_UP_MS = 20 * 60_000;
const LOOK_MS = 2_000;

const quote = (s: string): string => `'${s.replace(/'/g, `'\\''`)}'`;

export class FactoryUpdateHere {
  private upload?: Upload;
  /** An update is being started, or goes on. */
  private going = false;

  constructor(private readonly p: UpdatePorts) {}

  private get log(): string {
    return path.join(this.p.dir, 'update.log');
  }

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
      const from = s.from ? { from: s.from } : {};
      if (s.from && s.from !== version) return { state: 'done', words: `Updated: Beluga ${version} runs there now (it was ${s.from}).`, version, from: s.from };
      const code = this.exitCode();
      // The same version built again: installed, though its number didn't change.
      if (code === 0) return { state: 'done', words: `Installed: Beluga ${version} runs there now.`, version, ...from };
      if (code !== undefined || (this.p.now?.() ?? Date.now()) - s.at > GIVE_UP_MS) return { state: 'failed', words: `It still runs Beluga ${version}: ${this.lastLine() ?? 'the update didn’t take'}. Its log is ${this.log}.`, version, ...from };
    }
    return { state: s.state, words: s.words, version, ...(s.from ? { from: s.from } : {}), ...(s.command ? { command: s.command } : {}) };
  }

  /** The install's exit code, once it ended. */
  private exitCode(): number | undefined {
    try {
      const code = Number.parseInt(readFileSync(`${this.log}.exit`, 'utf8'), 10);
      return Number.isNaN(code) ? undefined : code;
    } catch {
      return undefined;
    }
  }

  /** Why the install failed, as it said it. */
  private lastLine(): string | undefined {
    try {
      const said = readFileSync(this.log, 'utf8').split('\n').map((l) => l.trim()).filter(Boolean);
      const line = said.filter((l) => l.startsWith('Beluga could not be installed: ')).at(-1) ?? said.at(-1);
      return line?.replace(/^Beluga could not be installed: /, '').replace(/\.$/, '').slice(0, 300);
    } catch {
      return undefined;
    }
  }

  /** The release newer than what runs, when there is one (automatic updates). */
  async newer(): Promise<string | undefined> {
    const latest = this.p.channel === 'stable' ? await this.p.latest() : undefined;
    const now = releaseOf(this.p.version);
    return latest && now && newer(latest, now) ? latest : undefined;
  }

  /** Beluga started: an update that was going on says how it ended (at once, or when its install ends). */
  resume(): void {
    const s = this.saved();
    if (s?.state !== 'restarting' && s?.state !== 'installing') return;
    this.going = true;
    this.follow();
  }

  /** Until the install ends: new work goes on then, and the admins hear how it went. */
  private follow(): void {
    const timer = setInterval(() => {
      const s = this.status();
      if (s.state === 'restarting' || s.state === 'installing') return;
      clearInterval(timer);
      this.going = false;
      this.p.hold(undefined);
      this.save({ state: s.state, words: s.words, ...(s.from ? { from: s.from } : {}) });
      this.p.notify?.(s.words);
    }, LOOK_MS);
    timer.unref();
  }

  async step(step: UpdateStep): Promise<UpdateStatus | { readonly id: string }> {
    switch (step.kind) {
      case 'status':
        return this.status();
      case 'check':
        return this.check();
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

  /** Why it can't update now: something runs there. */
  private async busy(): Promise<string | undefined> {
    const running = await this.p.running();
    return running.length ? `It is at work now (${running.join(', ')}), so nothing changed. Update when that ends, or stop it first.` : undefined;
  }

  /** What an update to the latest release would do now. Changes nothing. */
  private async check(): Promise<UpdateStatus> {
    const { version, channel } = this.p;
    if (channel !== 'stable') return { state: 'idle', words: 'Beluga Pre isn’t published: send it a build.', version };
    const latest = await this.p.latest();
    if (!latest) return { state: 'idle', words: 'GitHub didn’t say which release is the latest. Try again in a moment.', version };
    const found = this.isNewer(latest);
    return { state: 'idle', words: found ? `Beluga ${latest} is out.` : `It runs the latest release already (${latest}).`, version, latest, newer: found };
  }

  private isNewer(latest: string): boolean {
    const now = releaseOf(this.p.version);
    return now === undefined || newer(latest, now);
  }

  /** Update to the latest release, when it is newer than what runs and nothing runs. */
  async stable(): Promise<UpdateStatus> {
    const { version, serverRoot } = this.p;
    if (this.going) return this.status();
    if (!serverRoot) return { state: 'failed', words: 'This Beluga isn’t a server install, so it can’t update itself. Update it the way it was installed.', version };
    this.going = true;
    let started = false;
    try {
      const found = await this.check();
      if (!found.latest || !found.newer) return { ...found, ...this.save({ state: found.latest ? 'idle' : 'failed', words: found.words }) };
      if (!this.p.writable(path.dirname(serverRoot))) return this.save(this.needsSudo(serverRoot));
      const now = await this.start(path.join(serverRoot, 'bin', 'beluga'), ['update'], {}, `Installing Beluga ${found.latest}; Beluga there restarts by itself.`);
      started = now.state === 'restarting';
      return now;
    } finally {
      if (!started) this.going = false;
    }
  }

  private needsSudo(root: string): Omit<Saved, 'at'> {
    const home = path.dirname(root);
    return { state: 'needsSudo', words: `Beluga there is in ${home}, which only the administrator may change. Run this in a terminal there.`, command: `curl -fsSL ${INSTALL_URL} | sudo env BELUGA_HOME=${quote(home)} sh` };
  }

  /** Hold new work, look once more that nothing runs, and start the install. */
  private async start(command: string, args: readonly string[], env: Readonly<Record<string, string>>, words: string): Promise<UpdateStatus> {
    this.p.hold(HOLD_WORDS);
    try {
      const busy = await this.busy();
      if (busy) {
        this.p.hold(undefined);
        return this.save({ state: 'failed', words: busy });
      }
      for (const old of [this.log, `${this.log}.exit`]) rmSync(old, { force: true });
      // Kept before it starts: the Beluga that comes back says how it went.
      this.save({ state: 'restarting', words, from: this.p.version });
      await this.p.detached(command, args, env, this.log);
      this.follow();
      return this.status();
    } catch (err) {
      this.p.hold(undefined);
      return this.save({ state: 'failed', words: `The update didn’t start: ${err instanceof Error ? err.message : String(err)}` });
    }
  }

  private folder(id: string): string {
    return path.join(this.p.dir, 'updates', id);
  }

  private async begin(step: Extract<UpdateStep, { kind: 'begin' }>): Promise<{ readonly id: string }> {
    if (!this.p.serverRoot) throw new Error('This Beluga isn’t a server install: a server file can’t replace it. Update it the way it was installed.');
    if (this.going) throw new Error('An update goes on there already.');
    const busy = await this.busy();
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
    if (this.going) return this.status();
    this.going = true;
    const now = await this.start('sh', [installer, file], env, 'Installing it; Beluga there restarts by itself on the new version.');
    if (now.state !== 'restarting') this.going = false;
    return now;
  }
}

/**
 * Start the install so it outlives this Beluga: under systemd, in a unit of its own (stopping Beluga's
 * service would end anything in its group), else on its own session. Its output goes to `log`, and its
 * exit code to `log`.exit.
 */
export async function detachedRun(command: string, args: readonly string[], env: Readonly<Record<string, string>>, log: string): Promise<void> {
  const { spawn, spawnSync } = await import('node:child_process');
  const { closeSync, openSync } = await import('node:fs');
  const logged = ['-c', `"$0" "$@" >> ${quote(log)} 2>&1; echo $? > ${quote(`${log}.exit`)}`, command, ...args];
  if (process.platform === 'linux' && process.env.INVOCATION_ID && (process.getuid?.() ?? 0) !== 0) {
    const keep = ['PATH', 'HOME', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS', 'BELUGA_HOME', 'BELUGA_BIN_DIR'].flatMap((k) => (process.env[k] ? [`--setenv=${k}=${process.env[k]}`] : []));
    const sets = Object.entries(env).map(([k, v]) => `--setenv=${k}=${v}`);
    const r = spawnSync('systemd-run', ['--user', '--collect', '--quiet', `--unit=beluga-update-${Date.now()}`, ...keep, ...sets, '--', 'sh', ...logged], { windowsHide: true, stdio: 'ignore', timeout: 15_000 });
    if (r.status === 0) return;
  }
  const fd = openSync(log, 'a');
  const child = spawn('sh', logged, { windowsHide: true, detached: true, stdio: ['ignore', fd, fd], env: { ...process.env, ...env } });
  closeSync(fd);
  child.unref();
}
