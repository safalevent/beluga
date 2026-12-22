import { type PortScan, belongsTo, portsOf } from '../workspaces/ports.js';

/**
 * Which servers on a factory are a member's (BLG-1702). A port is theirs when:
 * - it is in the folder of work they may act in (the deepest folder it belongs to, as portsByFolder);
 * - every chat and worktree in that folder is work they may act in (two members' chats in one main
 *   folder: whose server it is can't be told, so it is nobody's);
 * - no other process holds the same port on another address (a database on 127.0.0.1 behind a dev
 *   server on ::1), and it isn't Beluga's own.
 */

export interface WorkspaceLike {
  readonly id: string;
  readonly path: string;
}

export interface MemberServer {
  readonly port: number;
  readonly name: string;
  /** The loopback address (or the one address) it answers on. */
  readonly host: string;
  /** Every chat and worktree in its folder. */
  readonly workspaceIds: readonly string[];
}

/** Where to connect for a listener's address: a wildcard is reached on its family's loopback. */
const reachable = (host: string): string => (host === '0.0.0.0' ? '127.0.0.1' : host === '::' ? '::1' : host);

export function memberServers(scan: PortScan, workspaces: readonly WorkspaceLike[], may: (workspaceId: string) => boolean, self: number = process.pid): MemberServer[] {
  const folders = new Map<string, string[]>();
  for (const w of workspaces) if (w.path) folders.set(w.path, [...(folders.get(w.path) ?? []), w.id]);
  const taken = new Set<number>();
  const out: MemberServer[] = [];
  for (const [dir, workspaceIds] of [...folders].sort(([a], [b]) => b.length - a.length)) {
    const ports = portsOf(scan.listeners, scan.facts, dir).filter((p) => !taken.has(p.port));
    for (const p of ports) taken.add(p.port);
    if (!workspaceIds.every(may)) continue;
    const alone = (port: number): boolean =>
      scan.listeners.every((l) => {
        if (l.port !== port) return true;
        const facts = scan.facts.get(l.pid);
        return l.pid !== self && facts !== undefined && belongsTo(facts, dir);
      });
    out.push(...ports.filter((p) => alone(p.port)).map((p) => ({ port: p.port, name: p.name, host: reachable(p.host), workspaceIds })));
  }
  return out;
}
