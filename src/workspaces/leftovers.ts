import path from 'node:path';
import { runBounded, within } from './bounded-run.js';
import { type OpenContainer, removeWorktreeContainers, worktreeContainers } from './docker.js';
import { type PortScan, belongsTo, nameOf, scanPorts } from './ports.js';
import { CLAUDE, type ProcRow, processRows, stopTestProcesses, testProcessesIn } from './test-procs.js';

/**
 * What a worktree has running (BLG-1173), and taking it all away when the worktree is deleted or
 * archived: nothing it started outlives it. Its processes are those test-procs.ts finds for a worktree
 * that's going (everything that carries its tag), and its servers: each process listening on a port
 * from its folder, with the scripts above it that work there too (`npm run dev` over vite) and what
 * runs under them. A shell or an editor that only has its folder open is never touched. Its Docker
 * containers are in docker.ts.
 */

export interface OpenServer {
  readonly pid: number;
  /** What it is, in a word: vite, next, node… */
  readonly name: string;
  /** Its command line, the worktree's path written as `.`. */
  readonly command: string;
  readonly ports: readonly number[];
}

export interface OpenProcess {
  readonly pid: number;
  readonly name: string;
  readonly command: string;
  /** How many processes run under it (they stop with it). */
  readonly under: number;
}

export interface OpenTerminal {
  readonly id: string;
  readonly title: string;
}

/** What deleting or archiving a worktree closes. */
export interface LeavePreview {
  readonly servers: readonly OpenServer[];
  readonly processes: readonly OpenProcess[];
  readonly containers: readonly OpenContainer[];
  readonly terminals: readonly OpenTerminal[];
  /** The look took too long (a stuck ps, lsof or Docker): what runs is unknown, and it all stops anyway. */
  readonly unknown?: boolean;
}

/** How long inUse looks before it takes the folder for one that is used. */
const IN_USE_MS = 15_000;

export const NOTHING_OPEN: LeavePreview = { servers: [], processes: [], containers: [], terminals: [] };

/** A shell you type in (not `sh -c`, which runs a script): where a server's scripts stop going up. */
const INTERACTIVE_SHELL = /^(-|\S*\/)?(zsh|bash|sh|fish|dash|ksh|tcsh|csh|nu|login|tmux|screen)(\s+-[a-z]*l[a-z]*)?(\s+-i)?\s*$/;

/** Its own pid and its parent's: never this daemon, nor the app that runs it. */
const own = (): Set<number> => new Set([process.pid, process.ppid]);

/**
 * The pids of a worktree's servers (listening on a port from its folder), each with the scripts above it
 * that work in its folder too. `cwds`: each process's folder, for the ones above.
 */
export function serverPids(scan: PortScan, rows: readonly ProcRow[], dir: string, cwds: ReadonlyMap<number, string>): { servers: Map<number, number[]>; seeds: number[] } {
  const servers = new Map<number, number[]>();
  for (const l of scan.listeners) {
    const facts = scan.facts.get(l.pid);
    if (!facts || !belongsTo(facts, dir) || own().has(l.pid)) continue;
    const ports = servers.get(l.pid) ?? [];
    if (!ports.includes(l.port)) servers.set(l.pid, [...ports, l.port].sort((a, b) => a - b));
  }
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const seeds = new Set<number>();
  for (const pid of servers.keys()) {
    let top = pid;
    // Up through the scripts that run it here (npm run dev → sh -c vite → node vite), never past a shell you type in.
    for (let p = byPid.get(byPid.get(pid)?.ppid ?? 0); p && p.pid > 1 && !own().has(p.pid); p = byPid.get(p.ppid)) {
      const command = commandOf(p.line);
      if (INTERACTIVE_SHELL.test(command) || CLAUDE.test(p.line)) break;
      const cwd = cwds.get(p.pid);
      if (!cwd || !(cwd === dir || cwd.startsWith(dir + path.sep))) break;
      top = p.pid;
    }
    seeds.add(top);
  }
  return { servers, seeds: [...seeds] };
}

/** The command alone, from a ps -E line (its environment follows the command: `NAME=value` words). */
function commandOf(line: string): string {
  const words = line.split(' ');
  const env = words.findIndex((w, i) => i > 0 && /^[A-Z_][A-Z0-9_]*=/.test(w));
  return (env < 0 ? words : words.slice(0, env)).join(' ').trim();
}

/** A command as shown: its program by name, the worktree's path as `.`, and short. */
export function shortCommand(command: string, dir: string): string {
  const named = command.trim().replace(/^\/\S*\/([^/\s]+)(?=\s|$)/, (whole, name: string) => (whole.startsWith(dir) ? whole : name));
  const flat = named.split(dir + path.sep).join('./').split(dir).join('.').replace(/\s+/g, ' ').trim();
  return flat.length > 120 ? `${flat.slice(0, 119)}…` : flat;
}

const run = (cmd: string, args: readonly string[]): Promise<string> => runBounded(cmd, args, 5_000, 16 * 1024 * 1024).then((r) => r.out);

/** Each process's folder (lsof), for the pids asked. */
async function cwdsOf(pids: readonly number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!pids.length || process.platform === 'win32') return out;
  const text = await run('lsof', ['-a', '-d', 'cwd', '-Fpn', '-p', pids.join(',')]);
  let pid = 0;
  for (const line of text.split('\n')) {
    if (line.startsWith('p')) pid = Number(line.slice(1));
    else if (line.startsWith('n') && pid) out.set(pid, line.slice(1));
  }
  return out;
}

/** Every process above the servers (to see which of them work in the folder). */
function above(scan: PortScan, rows: readonly ProcRow[]): number[] {
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const out = new Set<number>();
  for (const l of scan.listeners) for (let p = byPid.get(byPid.get(l.pid)?.ppid ?? 0); p && p.pid > 1 && !out.has(p.pid); p = byPid.get(p.ppid)) out.add(p.pid);
  return [...out];
}

/** One look at the OS: the worktree's processes (all of them, to stop), and its servers. */
async function look(dir: string): Promise<{ rows: ProcRow[]; pids: number[]; servers: Map<number, number[]>; seeds: number[]; scan: PortScan }> {
  const root = path.resolve(dir);
  const [rows, scan] = await Promise.all([processRows(), scanPorts()]);
  const mine = scan.listeners.filter((l) => {
    const f = scan.facts.get(l.pid);
    return f && belongsTo(f, root);
  });
  const cwds = mine.length ? await cwdsOf(above({ ...scan, listeners: mine }, rows)) : new Map<number, string>();
  const { servers, seeds } = serverPids(scan, rows, root, cwds);
  const pids = testProcessesIn(rows, root, true, seeds).filter((p) => !own().has(p));
  return { rows, pids, servers, seeds, scan };
}

/**
 * What a worktree has running now, grouped for a person: servers with their ports; the other processes
 * that aren't under one (each with how many run under it); its containers. What runs under a Claude
 * Code process (its tools, its MCP servers) isn't listed unless it's a server: they stop with its run.
 * Terminals are the caller's (the daemon knows them).
 */
export async function openIn(dir: string): Promise<LeavePreview> {
  const root = path.resolve(dir);
  const [{ rows, pids, servers }, containers] = await Promise.all([look(root), worktreeContainers(root)]);
  const set = new Set(pids);
  for (const pid of servers.keys()) set.add(pid);
  const byPid = new Map(rows.map((r) => [r.pid, r]));
  const kids = new Map<number, number[]>();
  for (const r of rows) if (set.has(r.pid)) kids.set(r.ppid, [...(kids.get(r.ppid) ?? []), r.pid]);
  const subtree = (pid: number): number[] => {
    const out: number[] = [];
    const queue = [...(kids.get(pid) ?? [])];
    while (queue.length) {
      const p = queue.shift()!;
      if (out.includes(p)) continue;
      out.push(p);
      queue.push(...(kids.get(p) ?? []));
    }
    return out;
  };
  // Under a Claude Code process: its run's own tools (they stop with the run).
  const underClaude = (pid: number): boolean => {
    for (let p = byPid.get(pid), n = 0; p && p.pid > 1 && n < 64; p = byPid.get(p.ppid), n++) if (CLAUDE.test(p.line)) return true;
    return false;
  };
  const shown = [...set].filter((p) => byPid.has(p) && !underClaude(p));
  const commands = await cleanCommands([...new Set([...shown, ...servers.keys()])]);
  const commandFor = (pid: number): string => shortCommand(commands.get(pid) ?? commandOf(byPid.get(pid)?.line ?? ''), root);
  const nameFor = (pid: number): string => {
    const command = commands.get(pid) ?? commandOf(byPid.get(pid)?.line ?? '');
    return nameOf(command, command.split(/\s/)[0] ?? '');
  };
  // A server is always listed, even one Claude started and still waits on: it closes too.
  const serverList: OpenServer[] = [...servers.entries()]
    .map(([pid, ports]) => ({ pid, name: nameFor(pid), command: commandFor(pid), ports }))
    .sort((a, b) => (a.ports[0] ?? 0) - (b.ports[0] ?? 0));
  // The rest: each top one (its parent isn't one of them), unless a server runs under it (that server says it).
  const processes: OpenProcess[] = shown
    .filter((pid) => !servers.has(pid) && !set.has(byPid.get(pid)?.ppid ?? 0))
    .filter((pid) => !subtree(pid).some((p) => servers.has(p)))
    .map((pid) => ({ pid, name: nameFor(pid), command: commandFor(pid), under: subtree(pid).length }));
  return { servers: serverList, processes, containers, terminals: [] };
}

/**
 * Whether anything works in a folder now: what openIn finds, or any process whose own folder is in it
 * (a shell you typed in too). For a folder that only goes when nobody uses it, so no answer reads as yes.
 */
export async function inUse(dir: string): Promise<boolean> {
  const root = path.resolve(dir);
  const look = async (): Promise<boolean> => {
    const [open, rows] = await Promise.all([openIn(root), processRows()]);
    if (open.servers.length || open.processes.length || open.containers.length) return true;
    const cwds = await cwdsOf([process.pid, ...rows.map((r) => r.pid)]);
    // It always knows this very process: a list without it is no answer. (Windows has no such list, and does not rename a folder in use.)
    if (process.platform !== 'win32' && !cwds.has(process.pid)) return true;
    return [...cwds].some(([pid, cwd]) => !own().has(pid) && (cwd === root || cwd.startsWith(root + path.sep)));
  };
  return within(look().catch(() => true), IN_USE_MS, () => true);
}

/** Commands without their environment (ps -E's lines carry it), for the pids asked. */
async function cleanCommands(pids: readonly number[]): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  if (!pids.length || process.platform === 'win32') return out;
  const text = await run('ps', ['-ww', '-o', 'pid=,command=', '-p', pids.join(',')]);
  for (const line of text.split('\n')) {
    const m = /^\s*(\d+)\s(.*)$/.exec(line);
    if (m) out.set(Number(m[1]), m[2]!.trim());
  }
  return out;
}

/**
 * Stop everything a worktree has running: its processes and servers (SIGTERM, then SIGKILL), and its
 * containers. `deleting`: gone for good, so its Compose projects' volumes, networks and images go too
 * (with `projects`: those archiving it found).
 * Never throws: what can't be stopped is logged. → how many processes and containers went.
 */
export async function closeLeftovers(dir: string, opts: { readonly deleting?: boolean; readonly projects?: readonly string[] } = {}): Promise<{ processes: number; containers: number; projects: readonly string[] }> {
  const root = path.resolve(dir);
  const [processes, containers] = await Promise.all([
    look(root)
      .then(({ rows, seeds }) => stopTestProcesses(root, { leaving: true, also: seeds, rows }))
      .catch((err: unknown) => (console.warn(`[leftovers] couldn't stop the processes of ${root}:`, err), 0)),
    removeWorktreeContainers(root, opts).catch((err: unknown) => (console.warn(`[leftovers] couldn't remove the containers of ${root}:`, err), { containers: 0, projects: [] as string[] })),
  ]);
  return { processes, containers: containers.containers, projects: containers.projects };
}
