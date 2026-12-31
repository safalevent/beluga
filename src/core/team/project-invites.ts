import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { z } from 'zod';
import { JsonFile, readJson } from '../../net/mesh/files.js';
import type { RepoRec } from './account.js';
import type { TeamProjectInvite, TeamState } from './model.js';
import type { TeamMsg } from './protocol.js';
import type { TeamBoards, TeamPart } from './service.js';

/**
 * A team on a project that has no repository the others could have too (a folder, or one whose origin
 * is on no host). Two friends find each other by a repository; here an invitation does it: the
 * project gets a key of its own ("invited:" and 128 random bits), the invitation carries it, and the
 * friend says which project of theirs it is. From then on it is a team like any other, found and
 * kept under that key as a repository's is.
 *
 * `team-projects.json`: the keys of this computer's projects, and the invitations that wait for you.
 */

const PREFIX = 'invited:';
const FileSchema = z.object({
  v: z.literal(1),
  keys: z.record(z.string(), z.object({ key: z.string(), label: z.string() })).default({}),
  invites: z.array(z.object({ id: z.string(), from: z.string(), name: z.string(), key: z.string(), label: z.string(), at: z.number() })).default([]),
});
type Kept = z.infer<typeof FileSchema>;
const MAX_INVITES = 20;

/** The keys of projects that were made a team's by an invitation. */
export class ProjectKeys {
  private kept: Kept;
  private readonly file: JsonFile | undefined;

  constructor(dir: string | null) {
    const file = dir ? path.join(dir, 'team-projects.json') : undefined;
    const read = file ? FileSchema.safeParse(readJson(file)) : undefined;
    this.kept = read?.success ? read.data : FileSchema.parse({ v: 1 });
    this.file = file ? new JsonFile(file, () => this.kept, 200) : undefined;
  }

  of(projectId: string): RepoRec | undefined {
    return this.kept.keys[projectId];
  }

  set(projectId: string, rec: RepoRec): void {
    this.keep({ keys: { ...this.kept.keys, [projectId]: { key: rec.key, label: rec.label } } });
  }

  get invites(): Kept['invites'] {
    return this.kept.invites;
  }

  keepInvites(invites: Kept['invites']): void {
    this.keep({ invites: invites.slice(-MAX_INVITES) });
  }

  flush(): void {
    this.file?.flush();
  }

  private keep(change: Partial<Kept>): void {
    this.kept = { ...this.kept, ...change };
    this.file?.changed();
  }
}

export class TeamInvites implements TeamPart {
  constructor(
    private readonly team: TeamBoards,
    private readonly keys: ProjectKeys,
  ) {}

  /** Ask a friend to work on this project as a team. */
  async invite(projectId: string, peerId: string): Promise<{ readonly name: string }> {
    const { mesh, store } = this.team.deps;
    const project = store.getState().projects.find((p) => p.id === projectId && p.root);
    if (!project) throw new Error('That project isn’t in Beluga');
    if (!mesh.isFriend(peerId)) throw new Error('Add them as a friend first');
    const why = this.team.cannot(peerId, 'team.invite');
    if (why) throw new Error(why);
    const name = this.team.nameOf(peerId);
    if (!this.keys.of(projectId)) {
      const has = this.team.repoLabelOf(projectId);
      if (has) throw new Error(`This project is ${has}. Once ${name} has it in Beluga too, you can team up on it.`);
      this.keys.set(projectId, { key: `${PREFIX}${randomBytes(16).toString('hex')}`, label: project.name.slice(0, 200) });
      await this.team.refreshRepos();
    }
    const rec = this.keys.of(projectId)!;
    this.team.expectYes(peerId, rec);
    this.team.send(peerId, { k: 'project_invite', key: rec.key, label: rec.label, id: randomBytes(9).toString('base64url') }, `project-invite:${rec.key}`);
    return { name };
  }

  /** Yes to an invitation: this project of yours is the one (none: not now). */
  async answer(id: string, projectId: string | undefined): Promise<void> {
    const inv = this.keys.invites.find((x) => x.id === id);
    if (!inv) throw new Error('That invitation isn’t here any more');
    if (projectId !== undefined) {
      if (!this.team.deps.mesh.isFriend(inv.from)) throw new Error('You aren’t friends any more');
      const has = this.team.repoLabelOf(projectId);
      const mine = this.keys.of(projectId);
      if (has && mine?.key !== inv.key) throw new Error(`This project is ${has} already. Pick the one you keep for “${inv.label}”.`);
      this.keys.set(projectId, { key: inv.key, label: inv.label });
      await this.team.refreshRepos();
      this.team.sayYes(inv.from, { key: inv.key, label: inv.label });
    } else this.team.sayNo(inv.from, inv.key);
    this.keys.keepInvites(this.keys.invites.filter((x) => x.id !== id));
    this.team.publish();
  }

  receive(from: string, m: TeamMsg): boolean {
    if (m.k !== 'project_invite') return false;
    const name = this.team.nameOf(from);
    const label = m.label.trim() || 'a project';
    // One for each project of theirs: asked again, the new one takes the old one's place.
    this.keys.keepInvites([...this.keys.invites.filter((x) => x.key !== m.key), { id: m.id, from, name, key: m.key, label, at: this.team.now() }]);
    this.team.deps.notify?.({ kind: 'people', tag: 'invited', title: `${name} invites you to work on ${label} as a team`, body: 'Right-click your project for it in the sidebar, and pick Join. Nothing is shared until then.', key: `project-invite:${m.id}` });
    this.team.publish();
    return true;
  }

  movePeer(from: string, to: string): void {
    if (this.keys.invites.some((x) => x.from === from)) this.keys.keepInvites(this.keys.invites.map((x) => (x.from === from ? { ...x, from: to } : x)));
  }

  view(): Partial<TeamState> {
    const { projects } = this.team.deps.store.getState();
    const open = projects.filter((p) => p.root && (this.keys.of(p.id) !== undefined || !this.team.repoLabelOf(p.id))).map((p) => p.id);
    const projectInvites: TeamProjectInvite[] = this.keys.invites.filter((x) => this.team.deps.mesh.isFriend(x.from)).map(({ id, from, label, at }) => ({ id, from, name: this.team.nameOf(from), label, at }));
    return { byInvite: open, ...(projectInvites.length ? { projectInvites } : {}) };
  }

  stop(): void {
    this.keys.flush();
  }
}
