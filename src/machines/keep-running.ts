import path from 'node:path';
import { rmSync } from 'node:fs';
import { z } from 'zod';
import { readJson, writeJson } from '../net/mesh/files.js';
import { type ServiceEnv, armService, disarmService, serviceInstalled } from '../cli/service.js';
import { machinesOf } from './registry.js';

/**
 * Keep running when the app quits (BLG-1329). On one of your computers, Beluga installs its login
 * service (launchd on a Mac, a systemd user service on Linux: src/cli/service.ts), so the daemon
 * keeps running after you quit the app, starts again at login, and your other devices and your
 * phone still reach it. The Mac app joins that daemon when it opens and hands its own daemon over
 * to it when it quits (packages/mac/src-tauri/src/daemon.rs).
 *
 * Your own app Mac quits as before unless you turn it on in Settings › Your Computers. Your choice
 * is kept in ~/.beluga/keep-running.json, on this device only. `auto`: Beluga installed the
 * service by itself (it was a computer), so it takes it out again by itself when it no longer is
 * one. A service you installed with `beluga service install` is never taken out unless you say Off.
 */

const KeepRunningFile = z.object({
  v: z.literal(1),
  /** What you said in Settings; missing: Beluga decides (on for a computer of yours). */
  choice: z.enum(['on', 'off']).optional(),
  /** Beluga installed the service by itself. */
  auto: z.boolean().optional(),
});
type KeepRunningFile = z.infer<typeof KeepRunningFile>;

export type KeepRunningChoice = 'on' | 'off' | 'default';
export type DeviceRole = 'app' | 'computer';

export interface KeepRunningView {
  /** This system has a login service Beluga can use (a Mac or Linux with systemd). */
  readonly supported: boolean;
  /** It keeps running when the app quits (the service is installed). */
  readonly on: boolean;
  /** Why: a computer of yours, you turned it on (or installed the service), or it's off. */
  readonly why: 'computer' | 'asked' | 'off';
  /** What you chose in Settings. */
  readonly choice: KeepRunningChoice;
  /** Set when the service couldn't be put in place or taken out. */
  readonly problem?: string;
}

export const keepRunningFile = (dir: string): string => path.join(dir, 'keep-running.json');

export function readKeepRunning(dir: string): KeepRunningFile {
  const parsed = KeepRunningFile.safeParse(readJson(keepRunningFile(dir)));
  return parsed.success ? parsed.data : { v: 1 };
}

function writeKeepRunning(dir: string, state: KeepRunningFile): void {
  if (!state.choice && !state.auto) {
    rmSync(keepRunningFile(dir), { force: true });
    return;
  }
  writeJson(keepRunningFile(dir), state);
}

/** What should happen to the service: put it in, take it out, or leave it as it is. */
export function keepRunningPlan(role: DeviceRole, state: KeepRunningFile, installed: boolean): 'arm' | 'disarm' | 'leave' {
  if (state.choice === 'on') return installed ? 'leave' : 'arm';
  if (state.choice === 'off') return installed ? 'disarm' : 'leave';
  if (role === 'computer') return installed ? 'leave' : 'arm';
  // Your app Mac: only a service Beluga put in by itself goes again; one you installed stays.
  return installed && state.auto ? 'disarm' : 'leave';
}

export interface KeepRunningDeps {
  /** Where Beluga keeps its things (~/.beluga). */
  readonly dir: string;
  readonly role: () => DeviceRole;
  readonly env: ServiceEnv;
}

const supportedOn = (platform: NodeJS.Platform): boolean => platform === 'darwin' || platform === 'linux';

function viewOf(deps: KeepRunningDeps, state: KeepRunningFile, problem?: string): KeepRunningView {
  const on = serviceInstalled(deps.env);
  const why = !on ? 'off' : state.choice === 'on' || !state.auto ? 'asked' : 'computer';
  return { supported: supportedOn(deps.env.platform), on, why, choice: state.choice ?? 'default', ...(problem ? { problem } : {}) };
}

/** Put the service in or take it out as this device's role and your choice say. */
export async function syncKeepRunning(deps: KeepRunningDeps): Promise<KeepRunningView> {
  const state = readKeepRunning(deps.dir);
  if (!supportedOn(deps.env.platform)) return viewOf(deps, state);
  const role = deps.role();
  const plan = keepRunningPlan(role, state, serviceInstalled(deps.env));
  if (plan === 'arm') {
    const problem = await armService(deps.env);
    if (problem) return viewOf(deps, state, problem);
    writeKeepRunning(deps.dir, { ...state, auto: state.choice !== 'on' });
  } else if (plan === 'disarm') {
    const problem = await disarmService(deps.env);
    if (problem) return viewOf(deps, state, problem);
    writeKeepRunning(deps.dir, { v: 1, ...(state.choice ? { choice: state.choice } : {}) });
  }
  return viewOf(deps, readKeepRunning(deps.dir));
}

/** Settings › Your Computers › Keep Running When You Quit: on, off, or as Beluga decides. */
export async function setKeepRunning(deps: KeepRunningDeps, choice: KeepRunningChoice): Promise<KeepRunningView> {
  const state = readKeepRunning(deps.dir);
  writeKeepRunning(deps.dir, { v: 1, ...(choice === 'default' ? {} : { choice }), ...(state.auto ? { auto: true } : {}) });
  return syncKeepRunning(deps);
}

/** What Settings shows, without changing anything. */
export function keepRunningStatus(deps: KeepRunningDeps): KeepRunningView {
  return viewOf(deps, readKeepRunning(deps.dir));
}

/** This daemon's deps: ~/.beluga, its role as its device set says, and the service as `beluga service` writes it. */
export function keepRunningDeps(session: object, dir: string, env: () => ServiceEnv): KeepRunningDeps {
  return {
    dir,
    role: () => machinesOf(session)?.runOnDevice().role ?? 'app',
    get env() {
      return env();
    },
  };
}

/** How soon after start, then how often, the daemon checks its role (a Mac becomes a computer when it joins). */
export const KEEP_RUNNING_FIRST_MS = 15_000;
export const KEEP_RUNNING_EVERY_MS = 5 * 60_000;

/** Keep the service as the role says while the daemon runs; returns the stop. */
export function watchKeepRunning(deps: KeepRunningDeps, log: (line: string) => void): () => void {
  let last: string | undefined;
  const check = (): void => {
    void syncKeepRunning(deps).then(
      (v) => {
        const now = v.problem ? `keep running: ${v.problem}` : `keep running when the app quits: ${v.on ? `on (${v.why})` : 'off'}`;
        if (now !== last) log(now);
        last = now;
      },
      (err: unknown) => log(`keep running: ${err instanceof Error ? err.message : String(err)}`),
    );
  };
  const first = setTimeout(check, KEEP_RUNNING_FIRST_MS);
  const every = setInterval(check, KEEP_RUNNING_EVERY_MS);
  first.unref();
  every.unref();
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
