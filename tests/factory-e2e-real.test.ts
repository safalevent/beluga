import { rowKey } from '../packages/mac/src/machines/remote-nesting.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { SocketClient } from '../src/ipc/socket-client.js';
import type { Project } from '../src/workspaces/types.js';
import { localSpeaker } from '../src/shared/agent-label.js';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import type { MachineView } from '../src/machines/machines.js';
import { meOn } from '../src/shared/factory.js';
import { ME, factorySource } from '../packages/mac/src/factory/sidebar/sidebar-model.js';
import { factoryGroupsOf, ownListSources, presenceLine } from '../packages/mac/src/factory/sidebar/factory-groups.js';
import type { RemoteSource } from '../packages/mac/src/machines/remote-work.js';
import type { FactoryView } from '../src/shared/factory.js';
import { type FakeModelServer, fakeModelServer } from './fake-model-server.js';
import { type Factory, type Member, door, factoryLog, guidedFactory, memberDaemon, originRepo, poll, startNet, stopNet } from './factory-e2e-real.js';

/**
 * The whole factory flow for real (BLG-1653): a headless factory set up with the guided
 * `beluga factory setup`, a fake OpenAI-compatible model server on its loopback, and a member whose
 * Beluga has no computers of its own. Real daemons, a local DHT, the app's own calls. It runs in a
 * Linux container: scripts/linux-test.sh --factory-e2e (FACTORY_E2E_REAL=1).
 */

const real = process.env.FACTORY_E2E_REAL === '1';
const MODEL = 'qwen3-fake-coder';

describe.skipIf(!real)('a real headless factory and a member with no computers', { retry: 0 }, () => {
  let model: FakeModelServer;
  let factory: Factory;
  let mia: Member;
  let fid = '';
  let there: SocketClient;
  let repo: ReturnType<typeof originRepo>;
  let factoryProject = '';
  let myProject = '';
  let chat = '';
  let runnerId = '';
  let taskKey = '';
  let taskWorktree = '';
  /** What the sidebar's Factories section shows of Lucebox, from the factory's own screen and its view (as the app builds it). */
  const sidebar = (view: FactoryView) => {
    const machine = { id: 'lucebox', name: 'Lucebox', status: 'online' } as unknown as MachineView;
    const snapshot = { projects: projectsThere().map((p) => ({ id: p.id, name: p.name, workspaces: p.workspaces.filter((w) => !w.archived).map((w) => ({ id: w.id, name: w.name, kind: w.kind })) })), plans: [], sentinels: [], tasks: [] };
    const { source, marks } = factorySource({ machine, live: true, snapshot } as unknown as RemoteSource, view, meOn(view));
    const keyed = new Map([...marks].map(([id, m]) => [`lucebox/${id}`, m] as const));
    const [group] = factoryGroupsOf([view], [{ ...source, machine }], keyed, () => 'lucebox');
    return { group: group!, source, marks: keyed, own: ownListSources([{ ...source, machine }], () => true, false) };
  };
  /** The factories Mia's app holds now, as they arrived (no asking). */
  const held = (): FactoryView | undefined => ((mia.client.store.getDomain() as { factories?: readonly FactoryView[] }).factories ?? []).find((f) => f.id === fid);
  const mine = (): readonly Project[] => mia.client.store.getDomain().projects as readonly Project[];
  const lucebox = async (m: Member = mia): Promise<FactoryView> => ((await m.client.call('factory.list')) as FactoryView[]).find((f) => f.id === fid)!;
  const projectsThere = (): readonly Project[] => there.store.getDomain().projects as readonly Project[];
  const itemIds = async (m: Member = mia): Promise<string[]> => ((await lucebox(m)).items ?? []).map((i) => i.item.id);

  beforeAll(async () => {
    await startNet();
    // On a common port, so the factory finds it by itself.
    model = await fakeModelServer({ models: [MODEL], port: 8000 });
  }, 60_000);
  afterAll(async () => {
    await stopNet();
    await model?.close();
  }, 60_000);

  it('guided setup: the factory runs and prints an invite', async () => {
    factory = await guidedFactory('Lucebox');
    expect(factory.printed).toContain('This computer is the factory Lucebox now');
    expect(factory.printed).toContain('It works once');
    expect(factory.printed).toMatch(/answers as Lucebox/);
  }, 180_000);

  it('join: the member joins with the invite and sees the factory', async () => {
    mia = await memberDaemon('Mia');
    // One Join, as a person clicks it once: it gets through the first time (BLG-1692).
    const t0 = Date.now();
    const joined = (await mia.client.call('factory.join', factory.link)) as { ok: boolean; error?: string };
    if (!joined.ok) throw new Error(`${joined.error}\n── factory log:\n${factoryLog(factory)}\n── Mia's log:\n${mia.log()}`);
    process.stdout.write(`Mia joined in ${Math.round((Date.now() - t0) / 1000)} s\n`);
    const view = await poll(async () => ((await mia.client.call('factory.list')) as FactoryView[]).find((f) => f.name === 'Lucebox'));
    fid = view.id;
    expect(view.you.role).toBe('admin');
    // She is herself there: her own peer id, never her Mac's device id.
    expect(view.you.peerId).toBe(mia.client.store.getDomain().selfId);
    expect(fid).toBeTruthy();
  }, 120_000);

  it('run: a chat on the factory, in the team’s project there', async () => {
    repo = originRepo();
    there = await door(mia, fid).catch((err: unknown) => {
      throw new Error(`${String(err)}\n── factory log:\n${factoryLog(factory, 60)}\n── Mia's log:\n${mia.log().split('\n').slice(-60).join('\n')}`);
    });
    // Mia is its first member, so its admin: she adds the team's repo there.
    await mia.client.call('factory.setup.addProject', fid, repo.origin);
    const project = await poll(async () => projectsThere().find((p) => p.name === 'team-app'), 120_000);
    factoryProject = project.id;
    // And on her own Mac: the same repo, found by its origin.
    const added = (await mia.client.call('projects.add', repo.clone(mkdtempSync(path.join(os.tmpdir(), 'mia-code-'))))) as { project?: { id: string } };
    myProject = added.project!.id;
    expect(myProject).toBeTruthy();
  }, 360_000);

  it('local model: the factory’s model shows as “Lucebox · <model>”, and the first message uses it', async () => {
    const runner = await poll(async () => (await lucebox()).runners?.find((r) => r.kind === 'local' && r.model === MODEL), 60_000);
    expect(runner.label).toBe(localSpeaker('Lucebox', MODEL));
    expect(runner.label).toMatch(/^Lucebox · /);
    const before = model.seen.length;
    const ws = (await there.call('workspaces.startChat', factoryProject, 'Say pong.', null, { runsWith: { kind: 'factory', id: runner.id } })) as { id: string };
    chat = ws.id;
    runnerId = runner.id;
    expect(chat).toMatch(/^chat-/);
    const asked = await poll(async () => model.seen.slice(before).find((r) => r.path.endsWith('/chat/completions') && r.model === MODEL), 180_000, 1000);
    expect(asked.model).toBe(MODEL);
    // The model's own key (none here) and no runner key ever reach it from a member.
    expect(model.seen.slice(before).every((r) => r.model === MODEL)).toBe(true);
    // Who it is: the member, by her own peer id on the factory (never her Mac's id).
    const view = await lucebox();
    const item = await poll(async () => (await lucebox()).items?.find((i) => i.item.id === chat));
    expect(item.owned?.owner).toBe(view.you.peerId);
  }, 240_000);

  it('board task: a task of mine starts on the factory, as me', async () => {
    const task = (await mia.client.call('board.create', { projectId: myProject, title: 'Tidy the README' })) as { key: string };
    taskKey = task.key;
    await mia.client.call('board.start', taskKey, { claude: false, place: 'Lucebox', runsWith: { kind: 'factory', id: runnerId } });
    const ws = await poll(async () => projectsThere().find((p) => p.id === factoryProject)?.workspaces.find((w) => !w.archived && w.kind === 'worktree' && w.id !== chat), 120_000);
    taskWorktree = ws.id;
    const item = await poll(async () => (await lucebox()).items?.find((i) => i.item.id === taskWorktree));
    expect(item.owned?.owner).toBe((await lucebox()).you.peerId);
  }, 180_000);

  it('run_on_place: my worktree’s command runs on the factory and its report comes back', async () => {
    const wt = (await mia.client.call('workspaces.newWorktree', myProject, 'try-report')) as string;
    const r = (await mia.client.call('factory.runThere', fid, wt, 'sh report.sh', { artifacts: ['out/report.txt'] })) as { ok: boolean; exitCode: number; output: string; artifacts?: Array<{ path: string; data: string }> };
    expect(r).toMatchObject({ ok: true, exitCode: 0 });
    expect(r.output).toContain('tests passed');
    const report = r.artifacts?.find((a) => a.path === 'out/report.txt');
    expect(Buffer.from(report!.data, 'base64').toString()).toMatch(/^ran on .+ as /);
  }, 180_000);

  it('run_on_place again after a fix: the same copy there, exactly my files, nothing pushed; it goes with my worktree', async () => {
    type Ran = { ok: boolean; exitCode: number; output: string; copy?: { id: string; state: string } };
    const wt = mine().flatMap((p) => p.workspaces).find((w) => w.name === 'try-report')!;
    const run = async (command: string): Promise<Ran> => (await mia.client.call('factory.runThere', fid, wt.id, command)) as Ran;
    const inCopy = () => projectsThere().flatMap((p) => p.workspaces).filter((w) => w.runCopy);
    writeFileSync(path.join(wt.path, 'check.sh'), 'echo mess > left.txt; echo wrong; exit 1\n');
    const failed = await run('sh check.sh');
    expect(failed).toMatchObject({ exitCode: 1, output: 'wrong\n', copy: { state: 'warm' } });
    writeFileSync(path.join(wt.path, 'check.sh'), 'test ! -e left.txt && test "$(git status --porcelain)" = "?? check.sh" && echo right\n');
    const passed = await run('sh check.sh');
    expect(passed).toMatchObject({ exitCode: 0, output: 'right\n', copy: { id: failed.copy!.id } });
    await poll(async () => inCopy().length === 1, 30_000);
    // A command that leaves the copy on the project's own branch: that branch must outlive the copy.
    const root = projectsThere().find((p) => p.id === factoryProject)!.root;
    expect(await run('git -C "$(git rev-parse --git-common-dir)/.." branch precious && git checkout -q -f precious')).toMatchObject({ exitCode: 0, copy: { id: passed.copy!.id } });
    // Nobody's row on the factory, and the branch never reached origin.
    expect(await itemIds()).not.toContain(passed.copy!.id);
    expect(execFileSync('git', ['ls-remote', '--heads', 'origin'], { cwd: wt.path, encoding: 'utf8' })).not.toContain('try-report');
    const runs = () => mia.client.store.getDomain().placeRuns ?? [];
    await poll(async () => runs().some((r) => r.state === 'passed' && r.copy?.id === passed.copy!.id), 30_000);
    await mia.client.call('workspaces.archive', wt.id);
    await poll(async () => inCopy().length === 0 && runs().every((r) => r.workspaceId !== wt.id), 60_000);
    expect(existsSync(root) ? execFileSync('git', ['-c', 'safe.directory=*', 'branch', '--list', 'precious', 'beluga-run/*'], { cwd: root, encoding: 'utf8' }).trim() : 'precious').toBe('precious');
  }, 180_000);

  it('run_on_place: a chat with no worktree runs its file there, for longer than a usual call takes', async () => {
    const chat = (await mia.client.call('workspaces.newChat', 'chats', 'print a tree')) as string;
    const dir = await poll(async () => mine().flatMap((p) => p.workspaces).find((w) => w.id === chat)?.path, 30_000);
    writeFileSync(path.join(dir, 'tree.sh'), 'sleep 22; echo "a tree"; exit 3\n');
    const r = (await mia.client.call('factory.runThere', fid, chat, 'sh tree.sh')) as { ok: boolean; exitCode: number; output: string };
    expect(r).toMatchObject({ exitCode: 3 });
    expect(r.output).toContain('a tree');
  }, 180_000);

  it('move: the task’s worktree comes here, then goes back to the factory', async () => {
    await mia.client.call('board.moveTo', taskKey, 'here');
    const here = await poll(async () => mine().find((p) => p.id === myProject)?.workspaces.find((w) => !w.archived && w.kind === 'worktree' && w.name !== 'try-report'), 120_000);
    // Gone from the factory's list of work as it arrived here.
    await poll(async () => !(await itemIds()).includes(taskWorktree), 30_000);
    await mia.client.call('board.moveTo', taskKey, 'Lucebox');
    const back = await poll(async () => projectsThere().find((p) => p.id === factoryProject)?.workspaces.find((w) => !w.archived && w.kind === 'worktree' && w.id !== taskWorktree && w.id !== chat), 120_000);
    taskWorktree = back.id;
    expect(mine().find((p) => p.id === myProject)?.workspaces.find((w) => w.id === here.id)?.archived ?? true).toBe(true);
  }, 300_000);

  it('sidebar: the Factories section has my work there, under its project, marked mine', async () => {
    const view = await lucebox();
    const { group, source, marks, own } = sidebar(view);
    const mineIds = group.mine.map((n) => n.row.item.id);
    expect(mineIds).toEqual(expect.arrayContaining([chat, taskWorktree]));
    expect(group.mine.every((n) => (marks as ReadonlyMap<string, { readonly person: string }>).get(rowKey(n.row))?.person === ME)).toBe(true);
    expect(group.others).toEqual([]);
    // Project work in both places: the factory's team-app work stays under team-app, beside mine here.
    const teamThere = source.snapshot!.projects.find((p) => p.name === 'team-app');
    expect(teamThere?.workspaces.map((w) => w.id)).toEqual(expect.arrayContaining([chat, taskWorktree]));
    expect(own[0]!.snapshot!.projects.some((p) => p.name === 'team-app')).toBe(true);
    expect(mine().some((p) => p.name === 'team-app')).toBe(true);
    expect(presenceLine(view, meOn(view))).toBe('1 of 1 online');
  }, 60_000);

  it('access: a change arrives in my app by itself', async () => {
    const ref = { kind: 'worktree' as const, id: taskWorktree };
    expect(held()?.items?.find((i) => i.item.id === taskWorktree)?.owned?.access).not.toBe('private');
    await mia.client.call('factory.access.set', fid, ref, 'private');
    // No factory.list: the change comes over the factory's one link.
    await poll(async () => held()?.items?.find((i) => i.item.id === taskWorktree)?.owned?.access === 'private', 10_000, 50);
    await mia.client.call('factory.access.set', fid, ref, 'open');
    await poll(async () => held()?.items?.find((i) => i.item.id === taskWorktree)?.owned?.access === 'open', 10_000, 50);
  }, 60_000);

  it('delete and archive: several chats there go from the list and the sidebar at once', async () => {
    const made: string[] = [];
    for (const n of ['one', 'two', 'three']) made.push((await there.call('workspaces.newChat', factoryProject, `scratch ${n}`)) as unknown as string);
    const ids = made.map((m) => (typeof m === 'string' ? m : (m as { id: string }).id));
    await poll(async () => ids.every((id) => held()?.items?.some((i) => i.item.id === id)), 10_000, 50);
    await there.call('workspaces.remove', ids[0]!, { quiet: true });
    await there.call('workspaces.remove', ids[1]!, { quiet: true });
    await there.call('workspaces.archive', ids[2]!, true, { quiet: true });
    // At once in what Mia's app holds (the change event), then in factory.list and the sidebar.
    await poll(async () => !ids.some((id) => held()?.items?.some((i) => i.item.id === id)), 2_000, 25);
    expect((await itemIds()).filter((id) => ids.includes(id))).toEqual([]);
    const { group } = sidebar(await lucebox());
    expect([...group.mine, ...group.others].map((n) => n.row.item.id).filter((id) => ids.includes(id))).toEqual([]);
  }, 60_000);

  it('sign-in: mine starts and is removed; the factory’s own account is untouched', async () => {
    const before = await lucebox();
    const factoryAccounts = JSON.stringify(before.you.accounts?.map((a) => a.factory) ?? []);
    // The factory's own sign-ins (an empty list and none are the same).
    const ownOf = (): string => JSON.stringify(Object.entries(factory.client.store.getDomain().prefs.subscriptions ?? {}).map(([k, v]) => [k, (v as { main?: unknown }).main ?? null, (v as { extra?: unknown[] }).extra ?? []]).filter(([, main, extra]) => main !== null || (extra as unknown[]).length));
    const ownSubs = ownOf();
    const started = (await mia.client.call('factory.signIn.start', fid, 'claude', 'mine').catch((err: unknown) => ({ error: String(err) }))) as { url?: string; error?: string };
    // With no internet here the sign-in may not open; it must be mine either way, and say so in words.
    expect(started.url ?? started.error).toBeTruthy();
    process.stdout.write(`sign-in start: ${JSON.stringify(started).slice(0, 300)}\n`);
    await mia.client.call('factory.signIn.remove', fid, 'claude', 'mine');
    const after = await poll(async () => {
      const v = await lucebox();
      return v.you.signIns.includes('claude') ? undefined : v;
    }, 15_000).catch(async () => {
      throw new Error(`Still signed in after Sign Out: ${JSON.stringify((await lucebox()).you)} / factory subs ${JSON.stringify(factory.client.store.getDomain().prefs.subscriptions)}`);
    });
    expect(JSON.stringify(after.you.accounts?.map((a) => a.factory) ?? [])).toBe(factoryAccounts);
    expect(ownOf()).toBe(ownSubs);
  }, 120_000);

  it('no residue: once my work there is removed, no worktree, scratch or short-lived run is left', async () => {
    const work = projectsThere().flatMap((p) => p.workspaces).filter((w) => w.kind !== 'main');
    for (const w of work) await there.call('workspaces.remove', w.id, { quiet: true });
    await poll(async () => (await itemIds()).length === 0, 30_000);
    for (const w of work) if (w.path && w.kind === 'worktree') expect(existsSync(w.path)).toBe(false);
    const shortLived = path.join(factory.home, 'factory', 'run-there.json');
    const left = existsSync(shortLived) ? (JSON.parse(readFileSync(shortLived, 'utf8')) as { ids?: string[] } | string[]) : [];
    expect(Array.isArray(left) ? left : (left.ids ?? [])).toEqual([]);
    const root = projectsThere().find((p) => p.id === factoryProject)!.root;
    const { execFileSync } = await import('node:child_process');
    const trees = execFileSync('git', ['-c', 'safe.directory=*', '-C', root, 'worktree', 'list', '--porcelain'], { encoding: 'utf8' }).split('\n').filter((l) => l.startsWith('worktree '));
    expect(trees).toHaveLength(1);
  }, 120_000);
});

describe.skipIf(!real)('three members on one factory', { retry: 0 }, () => {
  let model: FakeModelServer;
  let factory: Factory;
  let fid = '';
  const people: Record<'alice' | 'bob' | 'carol', Member> = {} as never;
  const doors: Record<'alice' | 'bob' | 'carol', SocketClient> = {} as never;
  let projectId = '';
  let runnerId = '';
  let aliceChat = '';
  const viewOf = async (m: Member): Promise<FactoryView> => ((await m.client.call('factory.list')) as FactoryView[]).find((f) => f.id === fid)!;
  const heldBy = (m: Member): FactoryView | undefined => ((m.client.store.getDomain() as { factories?: readonly FactoryView[] }).factories ?? []).find((f) => f.id === fid);
  const peerOf = async (m: Member): Promise<string> => (await viewOf(m)).you.peerId ?? '';

  beforeAll(async () => {
    await startNet();
    model = await fakeModelServer({ models: [MODEL], port: 8000 });
  }, 60_000);
  afterAll(async () => {
    model?.hold(false);
    await stopNet();
    await model?.close();
  }, 60_000);

  it('three join: Alice from the setup’s invite, Bob and Carol from hers; each is themselves there', async () => {
    factory = await guidedFactory('Teambox');
    // One Join each, as a person clicks it once (BLG-1692).
    const join = async (m: Member, link: string): Promise<void> => {
      const t0 = Date.now();
      const r = (await m.client.call('factory.join', link)) as { ok: boolean; error?: string };
      if (!r.ok) throw new Error(`${m.name} didn't join: ${r.error}\n── factory log:\n${factoryLog(factory)}\n── ${m.name}'s log:\n${m.log()}`);
      process.stdout.write(`${m.name} joined in ${Math.round((Date.now() - t0) / 1000)} s\n`);
    };
    people.alice = await memberDaemon('Alice');
    await join(people.alice, factory.link);
    fid = (await poll(async () => ((await people.alice.client.call('factory.list')) as FactoryView[])[0]))!.id;
    people.bob = await memberDaemon('Bob');
    people.carol = await memberDaemon('Carol');
    await join(people.bob, ((await people.alice.client.call('factory.invite', fid)) as { link: string }).link);
    await join(people.carol, ((await people.alice.client.call('factory.invite', fid)) as { link: string }).link);
    for (const k of ['alice', 'bob', 'carol'] as const) doors[k] = await door(people[k], fid);
    // Each one's view names them once their link is up.
    const ids = await Promise.all([people.alice, people.bob, people.carol].map((m) => poll(async () => (await viewOf(m))?.you.peerId, 30_000)));
    expect(new Set(ids).size).toBe(3);
    const members = await poll(async () => {
      const list = (await viewOf(people.alice)).members;
      return list.length === 3 ? list : undefined;
    }, 30_000);
    expect(members.map((m) => m.peerId).sort()).toEqual([...ids].sort());
    expect(members.find((m) => m.peerId === ids[0])?.role).toBe('admin');
  }, 900_000);

  it('presence: Alice’s app shows all three online', async () => {
    await poll(async () => heldBy(people.alice)?.members.filter((m) => m.online).length === 3, 30_000, 100);
  }, 60_000);

  it('access and knock: Bob knocks on Alice’s claimed chat; she lets him in; both see it live', async () => {
    const repo = originRepo();
    await people.alice.client.call('factory.setup.addProject', fid, repo.origin);
    projectId = (await poll(async () => (doors.alice.store.getDomain().projects as readonly Project[]).find((p) => p.name === 'team-app'), 120_000)).id;
    runnerId = (
      await poll(async () => (await viewOf(people.alice)).runners?.find((r) => r.kind === 'local' && r.model === MODEL), 60_000).catch(async (err: unknown) => {
        const v = await viewOf(people.alice);
        throw new Error(`${String(err)}: runners ${JSON.stringify(v.runners)}, model servers ${JSON.stringify(v.modelServers)}, the model saw ${model.seen.length}\n${factoryLog(factory)}`);
      })
    ).id;
    const made = (await doors.alice.call('workspaces.newChat', projectId, 'Alice’s notes')) as unknown as string | { id: string };
    aliceChat = typeof made === 'string' ? made : made.id;
    const ref = { kind: 'chat' as const, id: aliceChat };
    await poll(async () => (await viewOf(people.alice)).items?.some((i) => i.item.id === aliceChat), 15_000);
    // Private: Bob doesn't see it at all. Claimed: he sees it, may not work on it, and knocks.
    await people.alice.client.call('factory.access.set', fid, ref, 'private');
    await poll(async () => !heldBy(people.bob)?.items?.some((i) => i.item.id === aliceChat), 10_000, 50);
    await people.alice.client.call('factory.access.set', fid, ref, 'claimed');
    await poll(async () => heldBy(people.bob)?.items?.find((i) => i.item.id === aliceChat)?.owned?.access === 'claimed', 10_000, 50);
    await expect(doors.bob.call('session.submit', 'let me in', { channel: `ws:${aliceChat}` })).rejects.toThrow();
    await people.bob.client.call('factory.knock', fid, ref).catch((err: unknown) => {
      throw new Error(`knock: ${String(err)}`);
    });
    const bob = await peerOf(people.bob);
    // Alice's app gets the knock by itself (the change event; she asks nothing).
    await poll(async () => heldBy(people.alice)?.knocks.some((k) => k.item.id === aliceChat && k.from === bob), 10_000, 50);
    await people.alice.client.call('factory.knock.answer', fid, ref, bob, true);
    // Bob's app gets the chat by itself, with him let in.
    await poll(async () => heldBy(people.alice)?.items?.find((i) => i.item.id === aliceChat)?.owned?.letIn.includes(bob), 10_000, 50);
    expect(heldBy(people.alice)?.knocks.some((k) => k.item.id === aliceChat)).toBe(false);
    // Bob may work on it now.
    await poll(async () => (await doors.bob.call('session.submit', 'thanks, looking', { channel: `ws:${aliceChat}` })) !== undefined, 10_000, 200);
    expect(heldBy(people.bob)?.items?.find((i) => i.item.id === aliceChat)?.owned?.owner).toBe(await peerOf(people.alice));
  }, 240_000);

  it('queue turns: with one run at a time, Bob’s first run goes before Alice’s second', async () => {
    await people.alice.client.call('factory.queue.limits', fid, { running: 1, perMember: 64, mode: 'pinned' });
    model.hold(true);
    const start = async (m: 'alice' | 'bob', text: string): Promise<string> => ((await doors[m].call('workspaces.startChat', projectId, text, null, { runsWith: { kind: 'factory', id: runnerId } })) as { id: string }).id;
    await start('alice', 'Alice one');
    await poll(async () => ((await people.alice.client.call('factory.queue.list', fid)) as Array<{ state: string }>).some((q) => q.state === 'running'), 120_000, 500);
    await start('alice', 'Alice two');
    await start('bob', 'Bob one');
    const [alice, bob] = [await peerOf(people.alice), await peerOf(people.bob)];
    const queued = await poll(async () => {
      const q = (await people.alice.client.call('factory.queue.list', fid)) as Array<{ owner: string; state: string; position: number; runsWith: { kind: string } }>;
      const waiting = q.filter((x) => x.state === 'queued');
      return waiting.length >= 2 ? waiting : undefined;
    }, 60_000, 500);
    const order = [...queued].sort((a, b) => a.position - b.position).map((x) => x.owner);
    process.stdout.write(`queue: ${JSON.stringify(queued.map((x) => [x.owner === bob ? 'bob' : 'alice', x.state, x.position]))}\n`);
    expect(order[0]).toBe(bob);
    expect(order).toContain(alice);
    // Each run is its own member's: the owner is who started it, with what they picked.
    expect(queued.every((x) => x.runsWith.kind === 'factory')).toBe(true);
    // Bob sees the queue too, as the same order.
    const bobSees = (await people.bob.client.call('factory.queue.list', fid)) as Array<{ owner: string; state: string; position: number }>;
    expect(bobSees.filter((x) => x.state === 'queued').sort((a, b) => a.position - b.position).map((x) => x.owner)).toEqual(order);
    model.hold(false);
  }, 300_000);

  it('own subscriptions: each member’s sign-in is theirs alone, never the factory’s or another’s', async () => {
    for (const k of ['alice', 'bob', 'carol'] as const) await people[k].client.call('factory.signIn.start', fid, 'claude', 'mine').catch(() => undefined);
    // The factory keeps one per member; each member sees only their own account.
    const views = await Promise.all((['alice', 'bob', 'carol'] as const).map((k) => viewOf(people[k])));
    for (const v of views) expect((v.you.accounts ?? []).flatMap((a) => (a as { mine?: unknown[] }).mine ?? []).length).toBeLessThanOrEqual(1);
    const extra = ((factory.client.store.getDomain().prefs.subscriptions as Record<string, { extra?: unknown[] }>).claude?.extra ?? []).length;
    expect(extra).toBe(3);
    for (const k of ['alice', 'bob', 'carol'] as const) await people[k].client.call('factory.signIn.remove', fid, 'claude', 'mine');
    await poll(async () => (((factory.client.store.getDomain().prefs.subscriptions as Record<string, { extra?: unknown[] }>).claude?.extra ?? []).length === 0), 15_000);
  }, 120_000);

  it('mailbox: the admins’ switch and each member’s own', async () => {
    await people.alice.client.call('factory.drop.set', fid, true);
    await poll(async () => heldBy(people.bob)?.drop?.on === true, 10_000, 50);
    await people.bob.client.call('factory.drop.mine', fid, true);
    await poll(async () => (await viewOf(people.bob)).drop?.mine === true, 15_000);
    expect((await viewOf(people.carol)).drop?.mine).toBe(false);
    // Only an admin turns the factory's mailbox off.
    await expect(people.bob.client.call('factory.drop.set', fid, false)).rejects.toThrow();
  }, 60_000);

  it('leave and remove: Carol leaves, Alice removes Bob; Alice’s app shows it live, Bob is cut off', async () => {
    const [bob, carol] = [await peerOf(people.bob), await peerOf(people.carol)];
    await people.carol.client.call('factory.leave', fid);
    await poll(async () => !heldBy(people.alice)?.members.some((m) => m.peerId === carol), 15_000, 50);
    expect(((await people.carol.client.call('factory.list')) as FactoryView[]).some((f) => f.id === fid)).toBe(false);
    await people.alice.client.call('factory.members.remove', fid, bob);
    await poll(async () => !heldBy(people.alice)?.members.some((m) => m.peerId === bob), 15_000, 50);
    await expect(doors.bob.call('workspaces.newChat', projectId, 'after removal')).rejects.toThrow();
    expect(heldBy(people.alice)?.members.filter((m) => m.online).length).toBe(1);
  }, 120_000);
});
