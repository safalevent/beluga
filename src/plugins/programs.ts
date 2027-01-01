import type { ChildProcess } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createServer } from 'node:net';
import type { AddressInfo } from 'node:net';
import path from 'node:path';
import { baseEnv } from '../core/peer-run.js';
import { spawn } from '../core/proc.js';
import { killTree, ownGroup } from '../core/process-tree.js';
import type { ManifestProgram } from './manifest.js';
import type { PluginProgramView } from './model.js';

/**
 * The programs plugins run (manifest `programs`): started when a page needs one, told a free port,
 * watched until their page answers, and stopped whole with the plugin or with Beluga. They run as
 * you, with a plain environment: none of Beluga's own variables, and no keys it keeps.
 */

/** How long a program has to answer after it starts. */
const READY_MS = 30_000;
const LOG_LINES = 200;
/** How long one has to be gone after it was stopped, and to say whether it is busy (it may work out the answer). */
const GONE_MS = 10_000;
const BUSY_MS = 10_000;

export interface ProgramAt {
  readonly plugin: string;
  readonly dir: string;
  /** A folder the plugin may write in. */
  readonly data: string;
  readonly project?: { readonly id: string; readonly name: string; readonly root: string };
  /** More variables Beluga gives it: its line to Beluga's tools (external/plugin-line.ts), its page's script. */
  readonly env?: Readonly<Record<string, string>>;
}

interface Running {
  view: PluginProgramView;
  readonly plugin: string;
  child?: ChildProcess;
  readonly log: string[];
  readonly answer: Promise<string>;
}

/** A child that is no more, or never was. */
const gone = (child: ChildProcess): Promise<void> => (!child.pid || child.exitCode !== null || child.signalCode !== null ? Promise.resolve() : new Promise((resolve) => child.once('exit', () => resolve())));

const keyOf = (plugin: string, program: string, project?: string): string => `${plugin}/${program}/${project ?? ''}`;

/** `${name}` filled in, in one argument; a name nobody knows is a mistake worth saying. */
export function fill(text: string, values: Readonly<Record<string, string | undefined>>): string {
  return text.replace(/\$\{([^}]*)\}/g, (_m, name: string) => {
    const v = values[name];
    if (v === undefined) throw new Error(`\${${name}} means nothing here: use \${plugin}, \${project}, \${port} or \${data}`);
    return v;
  });
}

const withBin = (env: Record<string, string>, bin?: string): Record<string, string> => {
  if (!bin) return env;
  const name = Object.keys(env).find((k) => k.toUpperCase() === 'PATH') ?? 'PATH';
  return { ...env, [name]: [bin, env[name]].filter(Boolean).join(path.delimiter) };
};

const tryPort = (wanted: number): Promise<number> =>
  new Promise((resolve, reject) => {
    const s = createServer();
    s.once('error', reject);
    s.listen(wanted, '127.0.0.1', () => {
      const { port } = s.address() as AddressInfo;
      s.close(() => resolve(port));
    });
  });

/** Below the ports the system hands out by itself. */
const FIRST_PORT = 20_000;
const PORTS = 12_000;

/** The same port each time for the same program and project, while it is free: a page keeps its storage by its address. */
export async function portFor(key: string): Promise<number> {
  const wanted = FIRST_PORT + (createHash('sha256').update(key).digest().readUInt32BE(0) % PORTS);
  return tryPort(wanted).catch(() => tryPort(0));
}

export class PluginPrograms {
  private readonly all = new Map<string, Running>();

  constructor(
    private readonly changed: () => void,
    private readonly problem: (plugin: string, from: string, text: string) => void,
    /** A folder with a `beluga` command (launch.ts), for programs that work with Beluga; first on their PATH. */
    private readonly bin?: string,
    private readonly readyMs = READY_MS,
  ) {}

  of(plugin: string): PluginProgramView[] {
    return [...this.all.values()].filter((r) => r.plugin === plugin).map((r) => r.view);
  }

  /** What it printed last. */
  log(plugin: string): string[] {
    return [...this.all.values()].filter((r) => r.plugin === plugin).flatMap((r) => [`[${r.view.program}${r.view.project ? ` · ${r.view.project}` : ''}: ${r.view.state}]`, ...r.log]);
  }

  /** One that runs or starts already: its page's address. */
  running(plugin: string, program: string, project?: string): Promise<string> | undefined {
    const r = this.all.get(keyOf(plugin, program, project));
    return r && r.view.state !== 'failed' ? r.answer : undefined;
  }

  /** Its page's address, once it answers. One that runs is not started again; one that failed is. */
  start(at: ProgramAt, program: ManifestProgram): Promise<string> {
    const project = program.per === 'project' ? at.project : undefined;
    if (program.per === 'project' && !project) return Promise.reject(new Error(`${program.id} runs for a project: say which`));
    const key = keyOf(at.plugin, program.id, project?.id);
    const was = this.all.get(key);
    if (was && was.view.state !== 'failed') return was.answer;
    let settle!: { resolve: (url: string) => void; reject: (err: Error) => void };
    const answer = new Promise<string>((resolve, reject) => (settle = { resolve, reject }));
    // Whoever asked hears it; nobody asking is no crash.
    answer.catch(() => undefined);
    const running: Running = { plugin: at.plugin, log: [], answer, view: { program: program.id, ...(project ? { project: project.id } : {}), state: 'starting' } };
    this.all.set(key, running);
    this.changed();
    void this.run(key, running, at, project?.root, program).then(settle.resolve, (err: unknown) => {
      const text = err instanceof Error ? err.message : String(err);
      // Stopped meanwhile (a reload, the plugin turned off): not a failure of its own.
      if (this.all.get(key) === running) {
        running.view = { ...running.view, state: 'failed', error: text };
        this.problem(at.plugin, program.id, text);
        this.changed();
      }
      if (running.child) killTree(running.child);
      settle.reject(new Error(text));
    });
    return answer;
  }

  /** Why it can't be stopped for an update now, in words; undefined: it can. Only one that names a `busy` path is asked. */
  async busy(plugin: string, programs: readonly ManifestProgram[]): Promise<string | undefined> {
    const said = await Promise.all(
      this.of(plugin).map(async (v) => {
        if (v.state === 'starting') return 'it is starting.';
        const at = programs.find((p) => p.id === v.program)?.busy;
        if (!at || v.state !== 'running' || !v.url) return undefined;
        const answer = await fetch(`${new URL(v.url).origin}${at}`, { signal: AbortSignal.timeout(BUSY_MS), redirect: 'manual' }).then((r) => r.json() as Promise<{ busy?: unknown } | null>).catch(() => null);
        return answer?.busy === false ? undefined : 'it is working.';
      }),
    );
    return said.find(Boolean);
  }

  /** → whether every one is gone, for who must know (an update); a reload doesn't wait. */
  async stop(plugin: string, program?: string, project?: string): Promise<boolean> {
    let any = false;
    const going: Promise<void>[] = [];
    for (const [key, r] of [...this.all]) {
      if (r.plugin !== plugin || (program !== undefined && key !== keyOf(plugin, program, project))) continue;
      this.all.delete(key);
      if (r.child) {
        going.push(gone(r.child));
        killTree(r.child);
      }
      any = true;
    }
    if (any) this.changed();
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<boolean>((resolve) => (timer = setTimeout(() => resolve(false), GONE_MS)));
    return Promise.race([Promise.all(going).then(() => true), late]).finally(() => clearTimeout(timer));
  }

  close(): void {
    for (const r of this.all.values()) if (r.child) killTree(r.child);
    this.all.clear();
  }

  private async run(key: string, r: Running, at: ProgramAt, root: string | undefined, program: ManifestProgram): Promise<string> {
    const port = await portFor(key);
    const values = { plugin: at.dir, data: at.data, port: String(port), ...(root ? { project: root } : {}) };
    const [file, ...args] = ((process.platform === 'win32' && program.windows) || program.command).map((x) => fill(x, values));
    const env = Object.fromEntries(Object.entries(program.env ?? {}).map(([k, v]) => [k, fill(v, values)]));
    if (this.all.get(key) !== r) throw new Error('Stopped');
    const child = spawn(file!, args, { cwd: root ?? at.dir, env: { ...withBin(baseEnv(), this.bin), ...env, PORT: String(port), BELUGA_PLUGIN: at.plugin, ...at.env, ...(at.project ? { BELUGA_PROJECT: at.project.id, BELUGA_PROJECT_NAME: at.project.name } : {}) }, stdio: ['ignore', 'pipe', 'pipe'], detached: ownGroup(), windowsHide: true });
    r.child = child;
    const keep = (chunk: Buffer): void => {
      r.log.push(...chunk.toString('utf8').split(/\r?\n/).filter(Boolean).map((l) => l.slice(0, 500)));
      if (r.log.length > LOG_LINES) r.log.splice(0, r.log.length - LOG_LINES);
    };
    child.stdout?.on('data', keep);
    child.stderr?.on('data', keep);
    const gone = new Promise<never>((_resolve, reject) => {
      child.once('error', (err: NodeJS.ErrnoException) => reject(new Error(err.code === 'ENOENT' ? `${file} isn't installed on this computer.${program.needs ? ` It needs ${program.needs}.` : ''}` : err.message)));
      child.once('exit', (code, signal) => reject(new Error(`${program.id} stopped (${signal ?? `exit code ${code}`})${r.log.length ? `: ${r.log.slice(-3).join(' · ')}` : ''}`)));
    });
    gone.catch((err: Error) => {
      // It ran, and stopped by itself later: its page says so, with a way to start it again.
      if (this.all.get(key) !== r || r.view.state !== 'running') return;
      const { url: _url, ...rest } = r.view;
      r.view = { ...rest, state: 'failed', error: err.message };
      this.problem(at.plugin, program.id, err.message);
      this.changed();
    });
    const url = `http://127.0.0.1:${port}${program.path}`;
    await Promise.race([gone, this.answers(url, () => this.all.get(key) === r, program.id)]);
    if (this.all.get(key) !== r) throw new Error('Stopped');
    r.view = { ...r.view, state: 'running', url };
    this.changed();
    return url;
  }

  private async answers(url: string, wanted: () => boolean, name: string): Promise<void> {
    const until = Date.now() + this.readyMs;
    while (wanted()) {
      try {
        const res = await fetch(url, { signal: AbortSignal.timeout(3000), redirect: 'manual' });
        await res.body?.cancel();
        if (res.status < 500) return;
      } catch {
        // Not listening yet.
      }
      if (Date.now() > until) throw new Error(`${name} started, but its page did not answer in ${Math.round(this.readyMs / 1000)} seconds`);
      await new Promise((r) => setTimeout(r, 150));
    }
    throw new Error('Stopped');
  }
}
