import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { belugaHome } from '../core/home.js';
import { factoryDir, isFactory, readFactoryFile, writeFactoryFile } from '../factory/service.js';
import type { SocketClient } from '../ipc/socket-client.js';
import { hex } from '../companion/device-crypto.js';
import { loadDeviceKeys } from '../machines/device-key.js';
import { STANDBY_IDENTITY } from '../machines/identity-load.js';
import { readJson, writeJson } from '../net/mesh/files.js';
import { makeBackup, restoreBackup, saveBackup } from '../factory/backup.js';
import type { FactoryView, Invite, Role, SetupChecklist } from '../shared/factory.js';
import { type Exit, type Io, errorText } from './io.js';

/**
 * `beluga factory …` (BLG-1522): turn a headless Beluga into a factory, its own person that a team
 * joins, and run it from its own terminal. The terminal on the factory acts as its admin.
 */

export interface FactoryLink {
  list(): Promise<readonly FactoryView[]>;
  invite(id: string): Promise<Invite>;
  setRole(id: string, peerId: string, role: Role): Promise<unknown>;
  remove(id: string, peerId: string): Promise<unknown>;
  setupStatus(id: string): Promise<SetupChecklist>;
}

export const factoryLinkOf = (client: SocketClient): FactoryLink => ({
  list: () => client.call('factory.list') as Promise<readonly FactoryView[]>,
  invite: (id) => client.call('factory.invite', id) as Promise<Invite>,
  setRole: (id, peerId, role) => client.call('factory.members.setRole', id, peerId, role),
  remove: (id, peerId) => client.call('factory.members.remove', id, peerId),
  setupStatus: (id) => client.call('factory.setup.status', id) as Promise<SetupChecklist>,
});

/** Why this Beluga can't become a factory: it holds someone's account (a member's key must never be on it). */
export function whyNotFactory(home: string): string | undefined {
  const set = readJson(path.join(home, 'device-set.json')) as { owner?: { peerId?: string } } | undefined;
  if (set?.owner?.peerId || existsSync(path.join(home, STANDBY_IDENTITY))) {
    return 'This Beluga is one of someone’s computers, with their account. A factory is its own person: set it up on a fresh Beluga (or after `beluga computers start-fresh`).';
  }
  return undefined;
}

/** This computer's id as a factory: its own device key. */
const ownId = (home: string): string => hex(loadDeviceKeys(path.join(home, 'device-key.json')).device.publicKey);

/** The factory this daemon is (the view whose id is its own), or a word on why not. */
async function here(link: FactoryLink, io: Io): Promise<FactoryView | undefined> {
  if (!isFactory(belugaHome())) {
    io.err('This Beluga isn’t a factory. `beluga factory setup` makes it one.\n');
    return undefined;
  }
  const id = ownId(belugaHome());
  const own = (await link.list()).find((f) => f.id === id);
  if (!own) io.err('Beluga here hasn’t started as a factory yet. Restart it (`beluga stop`, then `beluga up`) and try again.\n');
  return own;
}

export function inviteWords(invite: Invite, qr: (text: string) => readonly string[]): string {
  const code = invite.code ? `${invite.code.slice(0, 4)}-${invite.code.slice(4, 8)}-${invite.code.slice(8)}` : '';
  const hours = Math.max(1, Math.round((invite.expires - Date.now()) / 3_600_000));
  return [
    'Open this link in Beluga on your Mac or PC (Join a Factory), or type the code there:',
    '',
    ...qr(invite.link),
    '',
    `  ${invite.link}`,
    ...(code ? [`  ${code}`] : []),
    '',
    `It works once, for the next ${hours} hours.`,
    '',
  ].join('\n');
}

const qrOf = async (): Promise<(text: string) => readonly string[]> => (await import('./qr.js')).qrLines;

export interface SetupDeps {
  readonly withLink: <T>(use: (link: FactoryLink) => Promise<T>) => Promise<T | undefined>;
  /** The service steps, given so a test runs without systemd (default: service.ts on this computer). */
  readonly service?: ServiceSteps;
  /** How long to wait for Beluga to answer as the factory. */
  readonly answerWaitMs?: number;
}

export interface SetupOptions {
  readonly name?: string;
  readonly ask: (q: string) => Promise<string>;
  readonly json?: boolean;
  /** 'factory': stop after the factory step (root writes the system unit next, BLG-1650). */
  readonly until?: string;
}

/** Keeping Beluga running: started (or found running) by a service, else in the background; what to do when neither. */
export interface ServiceSteps {
  keep(io: Io): Promise<{ readonly state: 'ok' | 'warn' | 'fail'; readonly words: string; readonly fix?: string }>;
  /** Start it again (it ran before this computer was a factory). */
  restart(): Promise<string | undefined>;
}

const sleep = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** The factory this daemon is, when it answers as one. */
const ownView = (link: FactoryLink, home: string): Promise<FactoryView | undefined> => link.list().then((all) => all.find((f) => f.id === ownId(home)));

/**
 * `beluga factory setup [--name <name>] [--json]`, guided (BLG-1650): one line per step, a fix for
 * each failure, the Set Up checks, then the invite and its QR. Running it again picks up where it
 * stopped. As root it makes the service user first (factory-setup.ts: rootSetup) and runs this as it.
 * With --json (Set Up a Factory over SSH, BLG-1566: machines.ssh.factorySetup) it asks nothing,
 * refuses a Beluga that is already a factory or someone's computer, and answers in one JSON line:
 * { factory, link, code, expires }, or { refused: 'factory' | 'computer', why, name? }, or { error }.
 */
export async function setupFactory(opts: SetupOptions, io: Io, deps: SetupDeps): Promise<Exit> {
  const home = belugaHome();
  const json = opts.json === true;
  const say = (line: string): void => (json ? undefined : io.out(line));
  const answer = (body: Record<string, unknown>): void => io.out(`${JSON.stringify(body)}\n`);
  const { readProgress, stepLine, writeProgress } = await import('./factory-setup.js');
  const done: string[] = [];
  const stop = (step: string): Exit => (writeProgress(home, { done, stopped: step }), 1);
  const before = readProgress(home);
  if (!json && before?.stopped) say(`Picking up where the last setup stopped (${before.stopped}).\n`);

  // 1. This computer is the factory.
  let name = readFactoryFile(home)?.name ?? '';
  const wasFactory = isFactory(home);
  if (!wasFactory) {
    const why = whyNotFactory(home);
    if (why) {
      if (json) answer({ refused: 'computer', why });
      else say(stepLine('fail', why, 'set the factory up on a fresh Beluga, or run `beluga computers start-fresh` first.'));
      return stop('factory');
    }
    const fallback = os.hostname().split('.')[0] || 'Factory';
    const typed = opts.name ?? (json ? fallback : await opts.ask(`What is this factory called? [${fallback}] `));
    name = typed.trim().slice(0, 80) || fallback;
    writeFactoryFile(home, { v: 1, name, icon: 'server', createdAt: Date.now() });
    say(stepLine('ok', `This computer is the factory ${name} now: its own person, with its own key`));
  } else if (json) {
    answer({ refused: 'factory', name, why: `This computer is already the factory ${name}: join it with an invite from one of its admins.` });
    return 1;
  } else {
    say(stepLine('ok', `This computer is the factory ${name}`));
  }
  done.push('factory');
  if (opts.until === 'factory') return writeProgress(home, { done }), 0;

  // 2. Kept running.
  const service = deps.service ?? (await realServiceSteps());
  const kept = await service.keep(json ? { ...io, out: () => undefined } : io);
  say(stepLine(kept.state, kept.words, kept.fix));
  if (kept.state === 'fail') {
    if (json) answer({ error: `${kept.words}. ${kept.fix ?? ''}`.trim() });
    return stop('service');
  }
  done.push('service');

  // 3. It answers, as the factory (once more after a restart: it may have run before it was one).
  const waitMs = deps.answerWaitMs ?? 60_000;
  let own: FactoryView | undefined;
  for (let waited = 0, restarted = false; waited < waitMs; waited += 1000) {
    let answered = false;
    own = await deps
      .withLink(async (link) => ((answered = true), ownView(link, home)))
      .catch(() => undefined);
    if (own) break;
    if (answered && !restarted && waited >= 5000) {
      restarted = true;
      await service.restart();
    }
    await sleep(1000);
  }
  if (!own) {
    const fix = 'see why with `beluga logs`, fix that, then run `beluga factory setup` again.';
    if (json) answer({ error: 'Beluga didn’t start as a factory there. Run `beluga up` on it, then `beluga factory invite`.' });
    else say(stepLine('fail', 'Beluga didn’t answer as the factory within a minute', fix));
    return stop('answers');
  }
  say(stepLine('ok', `Beluga ${own.version} answers as ${own.name}`));
  done.push('answers');

  // 4. The Set Up checks (never stop the setup: the factory's page fixes them later).
  if (!json && deps.withLink) {
    const { checklistLines } = await import('./factory-setup.js');
    const list = await deps.withLink((link) => link.setupStatus(own.id)).catch((err: unknown) => errorText(err));
    if (list && typeof list === 'object') say(`\nWhat it has (the Set Up checks):\n${checklistLines(list)}`);
    else say(stepLine('skip', `Couldn’t read the Set Up checks${typeof list === 'string' ? `: ${list}` : ''}`));
  }
  done.push('checks');

  // 5. The invite (an admin's: the first one in).
  const invite = await deps.withLink((link) => link.invite(own.id)).catch((err: unknown) => errorText(err));
  if (!invite || typeof invite === 'string') {
    if (json) answer({ error: `No invite: ${invite ?? 'Beluga stopped answering'}` });
    else say(stepLine('fail', `Couldn’t make an invite${invite ? `: ${invite}` : ''}`, 'run `beluga factory invite`.'));
    return stop('invite');
  }
  writeProgress(home, { done: [...done, 'invite'] });
  if (json) answer({ factory: own.name, link: invite.link, code: invite.code, expires: invite.expires });
  else io.out(`\n${inviteWords(invite, await qrOf())}`);
  return 0;
}

/** On this computer: the system unit root wrote, else the user's own service, else Beluga in the background. */
async function realServiceSteps(): Promise<ServiceSteps> {
  const s = await import('./service.js');
  const e = s.serviceEnv();
  const system = e.platform === 'linux' && existsSync(s.SYSTEM_UNIT_PATH);
  const active = async (user: boolean): Promise<boolean> => (await e.exec('systemctl', [...(user ? ['--user'] : []), 'is-active', s.SYSTEMD_UNIT])).out.trim() === 'active';
  const background = async (): Promise<string | undefined> => {
    const { runningDaemon } = await import('../daemon/files.js');
    if (runningDaemon()) await (await import('./stop.js')).stop({ out: () => undefined, err: () => undefined });
    const { startInBackground } = await import('./up.js');
    const died = startInBackground();
    let why: string | undefined;
    void died.then((r) => (why = r));
    for (let i = 0; i < 600 && !why && !runningDaemon(); i++) await sleep(100);
    return runningDaemon() ? undefined : (why ?? 'it didn’t start');
  };
  return {
    async keep() {
      if (system) {
        return (await active(false))
          ? { state: 'ok', words: `Beluga runs as the system service ${s.SYSTEMD_UNIT}` }
          : { state: 'fail', words: `The system service ${s.SYSTEMD_UNIT} isn’t running`, fix: `as root: \`sudo systemctl restart ${s.SYSTEMD_UNIT}\` (\`journalctl -u beluga\` says why it stopped), then \`beluga factory setup\` again.` };
      }
      if (s.serviceInstalled(e) && (e.platform !== 'linux' || (await active(true)))) return { state: 'ok', words: 'Beluga runs as a service, and starts by itself' };
      // Its own lines stay quiet: this step says one line, and what to do when it can't.
      const quiet: Io = { out: () => undefined, err: () => undefined };
      if ((await s.installService(e, quiet).catch(() => 1)) === 0) {
        return { state: 'ok', words: e.platform === 'linux' ? `Beluga runs as a systemd user service for ${e.user}, from boot` : 'Beluga runs as a launchd agent, from login' };
      }
      const bg = await background();
      if (bg) return { state: 'fail', words: `Beluga didn’t start (${bg})`, fix: 'see why with `beluga logs`, fix that, then run `beluga factory setup` again.' };
      const booted = e.platform === 'linux' ? await e.exec('systemctl', ['is-system-running']) : undefined;
      const noSystemd = booted !== undefined && (booted.code === 127 || /offline|not been booted|Failed to connect/i.test(booted.out));
      const fix = noSystemd
        ? 'this computer doesn’t run systemd (a container?): make `beluga up --foreground` its command, as this user, to keep Beluga running.'
        : e.platform === 'linux'
          ? `for it to start at boot, run \`sudo beluga factory setup\` once as root (it turns lingering on for ${e.user}, or sets up a system service), or \`sudo loginctl enable-linger ${e.user}\`, then \`beluga factory setup\` again.`
          : 'keep it running another way, or run `beluga service install` later.';
      return { state: 'warn', words: 'Beluga runs now, but not as a service: it stops when this computer restarts', fix };
    },
    async restart() {
      if (system) return 'The system service restarts only as root.';
      if (s.serviceInstalled(e)) {
        const r = e.platform === 'linux' ? await e.exec('systemctl', ['--user', 'restart', s.SYSTEMD_UNIT]) : await e.exec('launchctl', ['kickstart', '-k', `gui/${e.uid}/${s.LAUNCHD_LABEL}`]);
        return r.code === 0 ? undefined : r.out;
      }
      return background();
    },
  };
}

/** `beluga factory status`. */
export async function factoryStatus(link: FactoryLink, io: Io): Promise<Exit> {
  const f = await here(link, io);
  if (!f) return 1;
  const admins = f.members.filter((m) => m.role === 'admin').length;
  io.out(`${f.name} (${f.kind}, Beluga ${f.version})\n${f.members.length} member${f.members.length === 1 ? '' : 's'}, ${admins} admin${admins === 1 ? '' : 's'}${f.requests.length ? `, ${f.requests.length} asking to join` : ''}\n`);
  return 0;
}

/** `beluga factory invite`. */
export async function factoryInvite(link: FactoryLink, io: Io): Promise<Exit> {
  const f = await here(link, io);
  if (!f) return 1;
  io.out(inviteWords(await link.invite(f.id), await qrOf()));
  return 0;
}

/** `beluga factory members`. */
export async function factoryMembers(link: FactoryLink, io: Io): Promise<Exit> {
  const f = await here(link, io);
  if (!f) return 1;
  if (!f.members.length) io.out('Nobody has joined yet. `beluga factory invite` makes an invite.\n');
  for (const m of f.members) io.out(`${m.name.padEnd(24)} ${m.role}\n`);
  for (const r of f.requests) io.out(`${r.name.padEnd(24)} asking to join\n`);
  return 0;
}

const memberNamed = (f: FactoryView, which: string): FactoryView['members'][number] | undefined => {
  const lower = which.trim().toLowerCase();
  return f.members.find((m) => m.peerId === which || m.name.toLowerCase() === lower);
};

/** `beluga factory remove <name>` and `beluga factory role <name> admin|member`. */
export async function factoryChange(link: FactoryLink, which: string | undefined, role: string | undefined, io: Io): Promise<Exit> {
  if (!which) {
    io.err('Say whom: a member’s name, as `beluga factory members` lists them.\n');
    return 2;
  }
  if (role !== undefined && role !== 'admin' && role !== 'member') {
    io.err('A role is admin or member.\n');
    return 2;
  }
  const f = await here(link, io);
  if (!f) return 1;
  const m = memberNamed(f, which);
  if (!m) {
    io.err(`Nobody called ${which} is a member. \`beluga factory members\` lists them.\n`);
    return 1;
  }
  try {
    if (role) await link.setRole(f.id, m.peerId, role);
    else await link.remove(f.id, m.peerId);
  } catch (err) {
    io.err(`${errorText(err)}\n`);
    return 1;
  }
  io.out(role ? `${m.name} is ${role === 'admin' ? 'an admin' : 'a member'} now.\n` : `${m.name} is no longer a member; their apps were cut off.\n`);
  return 0;
}

/**
 * `beluga factory backup <file>`: the factory's own state in one file (0600), to set it up again on
 * another computer (backup.ts: never sign-ins or tokens). It holds the factory's own key: keep it safe.
 */
export function factoryBackup(file: string | undefined, io: Io): Exit {
  const home = belugaHome();
  if (!file) {
    io.err('Say where: `beluga factory backup <file>`.\n');
    return 2;
  }
  if (!isFactory(home)) {
    io.err('This Beluga isn’t a factory.\n');
    return 1;
  }
  saveBackup(path.resolve(file), makeBackup(factoryDir(home), path.join(home, 'identity.json')));
  io.out(`Saved to ${file} (only you can read it). It holds the factory’s own key, never a sign-in: keep it somewhere safe.\n`);
  return 0;
}

/** `beluga factory restore <file> [--replace]`: a backup brought back on this computer; members sign in again. Restart Beluga after. */
export function factoryRestore(file: string | undefined, replace: boolean, io: Io): Exit {
  const home = belugaHome();
  if (!file) {
    io.err('Say which: `beluga factory restore <file>`.\n');
    return 2;
  }
  try {
    const { restored } = restoreBackup(path.resolve(file), factoryDir(home), path.join(home, 'identity.json'), replace);
    io.out(`Restored ${restored.length} files. Restart Beluga here; members sign in to their agents again.\n`);
    return 0;
  } catch (err) {
    io.err(`${errorText(err)}\n`);
    return 1;
  }
}
