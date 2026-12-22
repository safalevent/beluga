import type { Session } from '../core/session.js';
import type { MachinePort, MachinePorts } from '../machines/forward.js';
import type { WorkspaceLike } from './member-ports-rule.js';
import { memberServers } from './member-ports-rule.js';
import { type PortScan, scanPorts } from '../workspaces/ports.js';
import { type MemberPolicy, memberPolicyOf } from './host.js';
import { turnByOf } from './turns.js';

/**
 * A member's dev servers on a factory, at localhost on their own computer (BLG-1702). The app's
 * Forwarder asks machines.ports, as it asks a computer of yours; here the answer holds only the
 * servers of that member's work (member-ports-rule.ts), and the same look decides again each time
 * their link opens a stream to a port, so a port that changed hands is never reached. In an Open chat
 * of somebody else's, the member who wrote last has its servers too: its agent works for them now,
 * and tells them the address.
 */

/** One look at the OS serves every member and every connection of a page for this long. */
const FRESH_MS = 1_000;

/** Where a member's stream goes, and whether they may still have it. */
export interface MemberPort {
  readonly host: string;
  readonly still: () => boolean;
}

export interface MemberPortsDeps {
  readonly workspaces: () => readonly WorkspaceLike[];
  readonly policy: () => MemberPolicy | undefined;
  /** The member whose message the chat of a workspace answers now. */
  readonly turnBy?: (workspaceId: string) => string | undefined;
  readonly scan?: () => Promise<PortScan>;
  readonly now?: () => number;
}

export class MemberPorts {
  private last?: { readonly at: number; readonly scan: Promise<PortScan> };

  constructor(private readonly deps: MemberPortsDeps) {}

  /** What the member's app forwards. No worktrees named: a factory takes no ports from a member's computer. */
  async list(peer: string): Promise<MachinePorts> {
    const servers = await this.servers(peer);
    return { worktrees: [], ports: servers.map((s): MachinePort => ({ workspaceId: s.workspaceIds[0]!, port: s.port, name: s.name })) };
  }

  /** The member's link asks for a port: where it is, or undefined when it isn't their work's. */
  async reach(peer: string, port: number): Promise<MemberPort | undefined> {
    const found = (await this.servers(peer)).find((s) => s.port === port);
    if (!found) return undefined;
    return { host: found.host, still: () => found.workspaceIds.every((id) => this.may(peer, id)) };
  }

  private may(peer: string, workspaceId: string): boolean {
    const policy = this.deps.policy();
    if (policy?.worksIn?.(peer, workspaceId)) return true;
    return this.deps.turnBy?.(workspaceId) === peer && policy?.mayPostIn?.(peer, workspaceId) === true;
  }

  private async servers(peer: string): Promise<ReturnType<typeof memberServers>> {
    const scan = await this.look();
    return memberServers(scan, this.deps.workspaces(), (id) => this.may(peer, id));
  }

  private look(): Promise<PortScan> {
    const now = (this.deps.now ?? Date.now)();
    if (this.last && now - this.last.at < FRESH_MS) return this.last.scan;
    const scan = (this.deps.scan ?? scanPorts)();
    this.last = { at: now, scan };
    return scan;
  }
}

const all = new WeakMap<object, MemberPorts>();

/** This factory's, one for all its members (they share each look). */
export function memberPortsOf(s: Pick<Session, 'store'>): MemberPorts {
  const had = all.get(s);
  if (had) return had;
  const made = new MemberPorts({ workspaces: () => s.store.getState().projects.flatMap((p) => p.workspaces), policy: () => memberPolicyOf(s), turnBy: (id) => turnByOf(s, `ws:${s.store.getState().projects.flatMap((p) => p.workspaces).find((w) => w.id === id)?.chat ?? id}`) });
  all.set(s, made);
  return made;
}
