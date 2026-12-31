import { existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { codexCommand } from '../../agent/runtime/codex/app-server.js';
import { refreshPath } from '../../core/login-path.js';
import { spawn } from '../../core/proc.js';
import { killTree, ownGroup } from '../../core/process-tree.js';
import type { AgentInstallRun } from '../../shared/agent-installs.js';
import { findTool } from '../../workspaces/tools.js';
import { findProgram } from '../setup.js';
import { keepOnPath } from './keep-path.js';
import { installNode, nodeFolder } from './node.js';
import { type InstallCommand, type InstallWay, NODE_MAJOR, installProblem, installWays, isOffline } from './plan.js';

/**
 * Installs an agent's CLI here, in the background: each of its ways in turn (plan.ts) until the agent itself
 * answers, its folder kept on PATH, and what happens kept for the screens to follow. One install per agent.
 */

/** A program run to its end, heard as it prints. */
export type RunProgram = (command: InstallCommand & { readonly shell?: boolean }, opts: { readonly signal: AbortSignal; readonly timeoutMs: number; readonly said?: (text: string) => void }) => Promise<{ readonly code: number; readonly out: string }>;

export interface InstallerDeps {
  /** Where the agent's CLI is here, by Beluga's own search for it. */
  readonly find: (id: string) => Promise<string | undefined>;
  /** The install command Beluga's own list of ACP agents has for it. */
  readonly listed?: (id: string) => Promise<string | undefined>;
  /** Installed and answering: the pickers ask every agent again. */
  readonly installed: (id: string) => Promise<unknown>;
  readonly platform?: NodeJS.Platform;
  readonly run?: RunProgram;
  readonly refresh?: () => Promise<void>;
  readonly keep?: (dir: string, signal: AbortSignal) => Promise<unknown>;
  /** Node here, new enough, else put there → npm's own command. */
  readonly npm?: (go: Going) => Promise<string>;
}

/** An install as its steps see it. */
export interface Going {
  readonly signal: AbortSignal;
  readonly step: (words: string) => void;
  readonly said: (text: string) => void;
}

const INSTALL_MS = 15 * 60_000;
const ANSWER_MS = 60_000;
const OUTPUT_KEEP = 12_000;

/** What a terminal would show of it: no colors or cursor moves, and a line drawn over itself is its last drawing. */
export const plainOutput = (text: string): string =>
  text
    // eslint-disable-next-line no-control-regex
    .replace(/\u001b(?:\[[0-?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)|[@-_])/g, '')
    .replace(/\r+\n/g, '\n')
    .replace(/[^\n]*\r(?=[^\n])/g, '')
    .replace(/\n{3,}/g, '\n\n');

export class AgentInstalls {
  private readonly runs = new Map<string, AgentInstallRun>();
  private readonly stops = new Map<string, AbortController>();
  private readonly platform: NodeJS.Platform;
  private readonly run: RunProgram;

  constructor(private readonly deps: InstallerDeps) {
    this.platform = deps.platform ?? process.platform;
    this.run = deps.run ?? runProgram;
  }

  list(): readonly AgentInstallRun[] {
    return [...this.runs.values()];
  }

  /** Start one, or the one going on (a second click); undefined: Beluga can't install it. */
  async start(id: string): Promise<AgentInstallRun | undefined> {
    const going = this.runs.get(id);
    if (going?.state === 'running') return going;
    const ways = installWays(id, { platform: this.platform, env: process.env }, await this.deps.listed?.(id));
    if (!ways.length) return undefined;
    // Two clicks at once: both waited above.
    const since = this.runs.get(id);
    if (since?.state === 'running') return since;
    const stop = new AbortController();
    this.stops.set(id, stop);
    const run: AgentInstallRun = { id, state: 'running', step: 'Starting', output: '' };
    this.runs.set(id, run);
    void this.go(id, ways, stop.signal).catch((err: unknown) => this.end(id, stop.signal, installProblem('The install', messageOf(err))));
    return run;
  }

  stop(id: string): void {
    if (this.runs.get(id)?.state !== 'running') return;
    this.patch(id, { state: 'stopped', step: 'Cancelled' });
    this.stops.get(id)?.abort();
  }

  stopAll(): void {
    for (const id of this.runs.keys()) this.stop(id);
  }

  private patch(id: string, patch: Partial<AgentInstallRun>): void {
    this.runs.set(id, { ...this.runs.get(id)!, ...patch });
  }

  private end(id: string, signal: AbortSignal, error: string): void {
    if (!signal.aborted) this.patch(id, { state: 'failed', step: 'Not installed', error });
  }

  private async go(id: string, ways: readonly InstallWay[], signal: AbortSignal): Promise<void> {
    const going: Going = {
      signal,
      step: (words) => !signal.aborted && this.patch(id, { step: words }),
      said: (text) => !signal.aborted && this.patch(id, { output: plainOutput(`${this.runs.get(id)!.output}${text}`).slice(-OUTPUT_KEEP) }),
    };
    going.step('Looking for it on this computer');
    if (await this.answers(id, signal)) return this.done(id, signal);
    const problems: string[] = [];
    for (const way of ways) {
      const out = await this.take(way, going);
      if (signal.aborted) return;
      going.step('Checking that it starts');
      // Asked of the agent itself, not the installer's exit code: "already installed" is an error to winget.
      const bin = await this.answers(id, signal);
      if (bin) {
        await this.keep(path.dirname(bin), signal);
        return this.done(id, signal);
      }
      if (signal.aborted) return;
      problems.push(out.code === 0 ? `${way.words === 'winget' || way.words === 'npm' ? way.words : 'The installer'} finished, but the agent doesn’t start.` : installProblem(way.words, out.out));
      if (isOffline(out.out)) break;
    }
    // The first way is its maker's own: why that one failed says the most.
    this.end(id, signal, problems[0] ?? 'It couldn’t be installed.');
  }

  private async take(way: InstallWay, going: Going): Promise<{ readonly code: number; readonly out: string }> {
    const opts = { signal: going.signal, timeoutMs: INSTALL_MS, said: going.said };
    try {
      if (way.kind === 'npm') {
        going.step('Getting ready to install it with npm');
        const npm = await (this.deps.npm ?? ((g) => npmHere(g, this.run, (dir) => this.keep(dir, g.signal))))(going);
        going.step('Installing it with npm');
        // Your own folder, wherever npm's settings say: the system's needs an administrator, and Beluga looks in this one.
        const windows = this.platform === 'win32';
        const prefix = windows ? path.join(process.env.APPDATA ?? path.join(os.homedir(), 'AppData', 'Roaming'), 'npm') : path.join(os.homedir(), '.local');
        addToOwnPath(windows ? prefix : path.join(prefix, 'bin'));
        const how = codexCommand(npm, ['install', '-g', '--prefix', prefix, '--no-fund', '--no-audit', ...way.packages]);
        return await this.run({ file: how.command, args: how.args, shell: how.shell }, opts);
      }
      if (way.kind === 'winget') {
        const winget = findProgram('winget');
        if (!winget) return { code: 1, out: 'This PC has no winget' };
        going.step('Installing it with winget');
        return await this.run({ file: winget, args: way.args }, opts);
      }
      going.step(`Running ${way.words}`);
      return await this.run(way.command, opts);
    } catch (err) {
      const why = messageOf(err);
      going.said(`${why}\n`);
      return { code: 1, out: why };
    }
  }

  /** The agent is here and says its version → where it is. */
  private async answers(id: string, signal: AbortSignal): Promise<string | undefined> {
    await (this.deps.refresh ?? (() => refreshPath(true)))();
    const bin = await this.deps.find(id);
    if (!bin || signal.aborted) return undefined;
    const how = codexCommand(bin, ['--version']);
    const said = await this.run({ file: how.command, args: how.args, shell: how.shell }, { signal, timeoutMs: ANSWER_MS }).catch(() => undefined);
    return said?.code === 0 ? bin : undefined;
  }

  /** Its folder goes on PATH, Beluga's and yours. */
  private async keep(dir: string, signal: AbortSignal): Promise<void> {
    addToOwnPath(dir);
    // Not kept (a locked-down PC): Beluga still finds it, so the install stands.
    await (this.deps.keep ? this.deps.keep(dir, signal) : keepOnPath(dir, { platform: this.platform, home: os.homedir(), env: process.env, run: (file, args, env) => this.run({ file, args, ...(env ? { env } : {}) }, { signal, timeoutMs: ANSWER_MS }) })).catch(() => undefined);
  }

  private async done(id: string, signal: AbortSignal): Promise<void> {
    await this.deps.installed(id).catch(() => undefined);
    if (!signal.aborted) this.patch(id, { state: 'done', step: 'Installed' });
  }
}

const messageOf = (err: unknown): string => {
  const cause = err instanceof Error && err.cause instanceof Error ? ` (${err.cause.message})` : '';
  return `${err instanceof Error ? err.message : String(err)}${cause}`;
};

function addToOwnPath(dir: string): void {
  const same = (d: string): string => (process.platform === 'win32' ? d.replace(/[\\/]+$/, '').toLowerCase() : d);
  const dirs = (process.env.PATH ?? '').split(path.delimiter).filter(Boolean);
  if (!dirs.some((d) => same(d) === same(dir))) process.env.PATH = [...dirs, dir].join(path.delimiter);
}

/** npm of a Node new enough for the agents: yours, else one Beluga puts there. */
async function npmHere(going: Going, run: RunProgram, keep: (dir: string) => Promise<void>): Promise<string> {
  const npmIn = (dir: string): string => path.join(dir, process.platform === 'win32' ? 'npm.cmd' : 'npm');
  const node = findTool('node');
  if (node) {
    const said = await run({ file: node, args: ['--version'] }, { signal: going.signal, timeoutMs: ANSWER_MS }).catch(() => undefined);
    const npm = findTool('npm');
    if (npm && Number(/^v(\d+)\./.exec(said?.out.trim() ?? '')?.[1] ?? 0) >= NODE_MAJOR) return npm;
  }
  going.step('Installing Node.js, which it needs');
  const place = { platform: process.platform, arch: process.arch, env: process.env, home: os.homedir() };
  const bin = await installNode({ ...place, signal: going.signal, said: (line) => going.said(`${line}\n`), run: (file, args) => run({ file, args }, { signal: going.signal, timeoutMs: INSTALL_MS }) });
  // Before an older Node on Beluga's PATH: the agent's launcher starts the first one it finds.
  process.env.PATH = [bin, ...(process.env.PATH ?? '').split(path.delimiter).filter((d) => d && d !== bin)].join(path.delimiter);
  await keep(bin);
  const npm = npmIn(nodeFolder(place).bin);
  if (!existsSync(npm)) throw new Error('Node.js was installed without npm');
  return npm;
}

const runProgram: RunProgram = ({ file, args, env, shell }, { signal, timeoutMs, said }) =>
  new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error('Cancelled'));
    // PowerShell 7's module folders, when Beluga was started from it, break Windows PowerShell's own commands.
    const { PSModulePath: _modules, ...own } = process.env;
    const child = spawn(file, [...args], { cwd: os.homedir(), env: { ...own, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true, detached: ownGroup(), ...(shell ? { shell: true } : {}) });
    let out = '';
    let late = false;
    const heard = (text: string): void => {
      out = `${out}${text}`.slice(-OUTPUT_KEEP);
      said?.(text);
    };
    child.stdout?.setEncoding('utf8').on('data', heard);
    child.stderr?.setEncoding('utf8').on('data', heard);
    const stop = (): void => killTree(child);
    const timer = setTimeout(() => {
      late = true;
      stop();
    }, timeoutMs);
    signal.addEventListener('abort', stop, { once: true });
    const over = (): void => {
      clearTimeout(timer);
      signal.removeEventListener('abort', stop);
    };
    child.on('error', (err) => (over(), reject(err)));
    child.on('close', (code) => (over(), resolve({ code: late ? 1 : (code ?? 1), out: late ? `${out}\nIt took too long and was stopped` : out })));
  });
