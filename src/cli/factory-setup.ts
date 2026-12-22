import { spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import type { SetupChecklist } from '../shared/factory.js';
import type { Exec, ServiceEnv } from './service.js';
import { type Exit, type Io, errorText } from './io.js';

/**
 * `beluga factory setup`, guided (BLG-1650): from a fresh install to an invite, one plain line per
 * step, and a fix for each step that fails. Run as root, it makes (or picks) the service user, installs
 * Beluga for it, turns lingering on (or writes a system unit with User= when that user has no systemd
 * of its own), then runs the rest as that user. Every step checks before it acts, so running it again
 * picks up where it stopped.
 */

export type StepState = 'ok' | 'fail' | 'warn' | 'skip';

/** One line per step; a failed or warned step also says what to do. */
export function stepLine(state: StepState, words: string, fix?: string): string {
  const mark = state === 'ok' ? '✓' : state === 'fail' ? '✗' : state === 'warn' ? '!' : '·';
  return `  ${mark} ${words}\n${fix ? `      What to do: ${fix}\n` : ''}`;
}

// ── Progress: what the last run got to, so a new run says where it picks up ──────────────────────

export interface Progress {
  readonly done: readonly string[];
  readonly stopped?: string;
}

export const progressPath = (home: string): string => path.join(home, 'factory-setup.json');

export function readProgress(home: string): Progress | undefined {
  try {
    const raw = JSON.parse(readFileSync(progressPath(home), 'utf8')) as { done?: unknown; stopped?: unknown };
    const done = Array.isArray(raw.done) ? raw.done.filter((d): d is string => typeof d === 'string').slice(0, 20) : [];
    return { done, ...(typeof raw.stopped === 'string' ? { stopped: raw.stopped.slice(0, 40) } : {}) };
  } catch {
    return undefined;
  }
}

export function writeProgress(home: string, p: Progress): void {
  try {
    writeFileSync(progressPath(home), `${JSON.stringify({ ...p, at: Date.now() })}\n`, { mode: 0o600 });
  } catch {
    // Only a note for the next run: setup goes on without it.
  }
}

// ── Root's half ──────────────────────────────────────────────────────────────────────────────────

export interface Account {
  readonly name: string;
  readonly uid: number;
  readonly home: string;
}

const USER_NAME = /^[a-z_][a-z0-9_-]{0,31}$/;

/** One line of /etc/passwd (getent passwd <user>). */
export function parsePasswd(line: string): Account | undefined {
  const f = line.trim().split(':');
  if (f.length < 7 || !f[0] || !f[5]) return undefined;
  const uid = Number(f[2]);
  return Number.isInteger(uid) ? { name: f[0], uid, home: f[5] } : undefined;
}

export interface RootPorts {
  readonly exec: Exec;
  readonly exists: (file: string) => boolean;
  readonly write: (file: string, text: string) => void;
  /** Run a command here, its input and output this terminal's; resolves with its exit code. */
  readonly run: (cmd: string, args: readonly string[], opts: { readonly cwd: string; readonly env: Readonly<Record<string, string>> }) => Promise<number>;
  /** This install's folder (BELUGA_SERVER_ROOT), copied for the service user when it has none. */
  readonly serverRoot?: string;
  /** Beluga's folder name in a home (.beluga, or a channel's). */
  readonly homeName: string;
  /** The service files (service.ts), given so a test can check them without systemd. */
  readonly systemUnit: (e: ServiceEnv, user: { readonly name: string; readonly home: string }) => string;
  readonly systemUnitPath: string;
  /** The unit's name and the command's: beluga.service and beluga, or Beluga Pre's (BLG-1649). */
  readonly unitName?: string;
  readonly binName?: string;
  readonly busWaitMs?: number;
  readonly sleep?: (ms: number) => Promise<void>;
}

export interface RootOptions {
  readonly user: string;
  readonly name?: string;
}

async function account(user: string, io: Io, p: RootPorts): Promise<Account | undefined> {
  const found = await p.exec('getent', ['passwd', user]);
  const known = found.code === 0 ? parsePasswd(found.out) : undefined;
  if (known) {
    io.out(stepLine('ok', `The service user ${user} is there (home ${known.home})`));
    return known;
  }
  const made = await p.exec('useradd', ['--create-home', '--shell', '/bin/bash', user]);
  const again = made.code === 0 ? parsePasswd((await p.exec('getent', ['passwd', user])).out) : undefined;
  if (!again) {
    io.out(stepLine('fail', `Couldn’t make the service user ${user}${made.out ? `: ${made.out.split('\n')[0]}` : ''}`, `make it yourself (\`useradd --create-home ${user}\`), then run \`sudo beluga factory setup\` again.`));
    return undefined;
  }
  io.out(stepLine('ok', `Made the service user ${user} (home ${again.home}): Beluga runs as it, never as root`));
  return again;
}

const versionOf = (p: RootPorts, root: string): string | undefined => {
  try {
    return p.exists(path.posix.join(root, 'VERSION')) ? readFileSync(path.posix.join(root, 'VERSION'), 'utf8').trim() : undefined;
  } catch {
    return undefined;
  }
};

/** Beluga in the service user's own folder (it updates itself there, no sudo), and `beluga` for everyone. Root's half is Linux only, so its paths are POSIX ones. */
async function installFor(a: Account, io: Io, p: RootPorts): Promise<string | undefined> {
  const folder = path.posix.join(a.home, p.homeName);
  const target = path.posix.join(folder, 'server');
  const launcher = path.posix.join(target, 'bin', 'beluga');
  const fresh = p.serverRoot && path.posix.resolve(p.serverRoot) !== path.posix.resolve(target) && (!p.exists(launcher) || versionOf(p, p.serverRoot) !== versionOf(p, target));
  if (fresh) {
    const steps: ReadonlyArray<readonly [string, readonly string[]]> = [
      ['mkdir', ['-p', folder]],
      ['rm', ['-rf', `${target}.new`]],
      ['cp', ['-a', p.serverRoot!, `${target}.new`]],
      ['rm', ['-rf', target]],
      ['mv', [`${target}.new`, target]],
      ['chown', ['-R', `${a.name}:`, folder]],
    ];
    for (const [cmd, args] of steps) {
      const r = await p.exec(cmd, args);
      if (r.code !== 0) {
        io.out(stepLine('fail', `Couldn’t put Beluga in ${target} (${cmd}: ${r.out.split('\n')[0] || `exit ${r.code}`})`, 'check the disk has room, then run `sudo beluga factory setup` again.'));
        return undefined;
      }
    }
  } else if (!p.exists(launcher)) {
    io.out(stepLine('fail', `Beluga isn’t installed for ${a.name}`, `install it as root with install.sh (it installs for ${a.name}), then run \`sudo beluga factory setup\` again.`));
    return undefined;
  }
  const link = await p.exec('ln', ['-sf', launcher, `/usr/local/bin/${p.binName ?? 'beluga'}`]);
  io.out(stepLine('ok', `Beluga ${versionOf(p, target) ?? ''} is installed for ${a.name} in ${target}${link.code === 0 ? `, and \`${p.binName ?? 'beluga'}\` works for everyone` : ''}`.replace('Beluga  is', 'Beluga is')));
  return launcher;
}

type Keeper = 'user' | 'system' | 'none';

/** Who keeps Beluga running: the user's own systemd (lingering on), else the system's, else nobody (a container). */
async function keeper(a: Account, io: Io, p: RootPorts): Promise<Keeper> {
  const systemd = await p.exec('systemctl', ['is-system-running']);
  if (systemd.code === 127 || /offline|unknown/.test(systemd.out) || /not been booted|Failed to connect/i.test(systemd.out)) {
    io.out(stepLine('warn', 'This computer doesn’t run systemd (a container?): Beluga runs until the computer restarts', 'to keep it running, make `beluga up --foreground` (as the service user) the container’s command.'));
    return 'none';
  }
  const bus = `/run/user/${a.uid}/bus`;
  if ((await p.exec('loginctl', ['enable-linger', a.name])).code === 0) {
    const sleep = p.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    for (let waited = 0; waited < (p.busWaitMs ?? 10_000) && !p.exists(bus); waited += 250) await sleep(250);
  }
  if (p.exists(bus)) {
    io.out(stepLine('ok', `Lingering is on for ${a.name}: Beluga starts at boot, before anyone logs in`));
    return 'user';
  }
  io.out(stepLine('ok', `${a.name} has no systemd of its own here: Beluga runs as a system service for it instead`));
  return 'system';
}

const childEnv = (a: Account, keep: Keeper): Record<string, string> => ({
  PATH: `/usr/local/bin:${process.env.PATH ?? '/usr/bin:/bin'}`,
  HOME: a.home,
  USER: a.name,
  LOGNAME: a.name,
  SHELL: '/bin/bash',
  ...(process.env.TERM ? { TERM: process.env.TERM } : {}),
  ...(process.env.LANG ? { LANG: process.env.LANG } : {}),
  ...(keep === 'user' ? { XDG_RUNTIME_DIR: `/run/user/${a.uid}` } : {}),
});

/** `sudo beluga factory setup`: root's steps, then the rest as the service user. */
export async function rootSetup(opts: RootOptions, io: Io, p: RootPorts): Promise<Exit> {
  if (!USER_NAME.test(opts.user)) {
    io.err(`${opts.user.slice(0, 40)} isn’t a user name Linux takes: lower-case letters, digits, - and _.\n`);
    return 2;
  }
  io.out(`Setting up this computer as a factory. Beluga runs as the user ${opts.user}.\n`);
  const a = await account(opts.user, io, p);
  if (!a) return 1;
  const launcher = await installFor(a, io, p);
  if (!launcher) return 1;
  const keep = await keeper(a, io, p);
  const as = (more: readonly string[]): Promise<number> =>
    p.run('runuser', ['-u', a.name, '--', launcher, 'factory', 'setup', ...(opts.name ? ['--name', opts.name] : []), ...more], { cwd: a.home, env: childEnv(a, keep) });
  const exit = (code: number): Exit => (code === 0 ? 0 : 1);
  if (keep !== 'system') return exit(await as([]));
  // The system unit: first the factory itself (its name), then the service, then the rest.
  if ((await as(['--until', 'factory'])) !== 0) return 1;
  const e: ServiceEnv = { platform: 'linux', home: a.home, uid: a.uid, user: a.name, command: [launcher], env: { PATH: '/usr/local/bin:/usr/bin:/bin', BELUGA_SERVICE: '1' }, exec: p.exec };
  try {
    p.write(p.systemUnitPath, p.systemUnit(e, a));
  } catch (err) {
    io.out(stepLine('fail', `Couldn’t write ${p.systemUnitPath}: ${errorText(err)}`, 'run it as root: `sudo beluga factory setup`.'));
    return 1;
  }
  const unit = p.unitName ?? 'beluga.service';
  for (const args of [['daemon-reload'], ['enable', unit], ['restart', unit]]) {
    const r = await p.exec('systemctl', args);
    if (r.code !== 0) {
      io.out(stepLine('fail', `systemd didn’t take the service (systemctl ${args.join(' ')}: ${r.out.split('\n')[0] || `exit ${r.code}`})`, '`journalctl -u beluga` says why. Fix that, then run `sudo beluga factory setup` again.'));
      return 1;
    }
  }
  io.out(stepLine('ok', `Beluga runs as the system service ${unit}, as ${a.name}`));
  return exit(await as([]));
}

/** The real ports: this computer. */
export function realRootPorts(exec: Exec, homeName: string, unit: RootPorts['systemUnit'], unitPath: string, serverRoot?: string, names?: { readonly unitName: string; readonly binName: string }): RootPorts {
  return {
    ...(names ?? {}),
    exec,
    exists: existsSync,
    write: (file, text) => writeFileSync(file, text),
    run: async (cmd, args, opts) => {
      // What this process printed goes out first (a pipe is written later, and spawnSync blocks).
      await new Promise<void>((r) => process.stdout.write('', () => r()));
      const r = spawnSync(cmd, [...args], { stdio: 'inherit', cwd: opts.cwd, env: opts.env });
      return r.error ? 127 : (r.status ?? 1);
    },
    ...(serverRoot ? { serverRoot } : {}),
    homeName,
    systemUnit: unit,
    systemUnitPath: unitPath,
  };
}

// ── The checks, with a fix for each ────────────────────────────────────────────────────────────────

const FIXES: Readonly<Record<string, string>> = {
  tools: 'install them on the factory’s page in Beluga (Set Up…), or in a terminal here.',
  signIns: 'sign the factory in from its page in Beluga (Set Up… › Sign-ins), or here: `gh auth login`, and `claude` then /login.',
  projects: 'add one by its git URL on the factory’s page in Beluga (Set Up… › Add a Project), or here: `beluga project add <git URL>`.',
};

/** The Set Up checklist (docs/factory.md, What Set Up checks), one line each; optional ones never fail. */
export function checklistLines(list: SetupChecklist): string {
  return list.lines
    .map((l) => {
      const optional = l.id === 'models' || l.id === 'slack';
      if (l.state === 'ok') return stepLine('ok', l.words);
      if (optional || l.state === 'unknown') return stepLine('skip', l.words);
      return stepLine('warn', l.words, FIXES[l.id]);
    })
    .join('');
}
