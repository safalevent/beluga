import { belugaChannel } from '../core/channel.js';
import type { Session } from '../core/session.js';
import { needMachines } from '../machines/registry.js';
import { factoriesOf, factoryCall, factoryChanged, type FactoryMethod, hostOwnsUpdate } from '../factory/host.js';
import type { Args } from './api.js';
import { fromPhone } from '../core/client-context.js';
import type { FactoryView } from '../shared/factory.js';
import { phoneJoined } from '../shared/factory-join.js';

/** What each `factory.*` method does (see factory-api.ts): the host's answer, or that factories aren't ready yet. */

type FactoryHandlers = { readonly [M in FactoryMethod]: (s: Session, ...args: Args<M>) => unknown };

const via =
  <M extends Exclude<FactoryMethod, 'factory.list'>>(method: M) =>
  (s: Session, ...args: Args<M>): unknown => {
    // Whatever it changed (an access, a knock, a member) reaches members' links as the factory's next batch (BLG-1640).
    const done = (): void => factoryChanged(s);
    try {
      const value = factoryCall(s, method, args);
      if (value instanceof Promise) return value.finally(done);
      done();
      return value;
    } catch (err) {
      done();
      throw err;
    }
  };

export const FACTORY_HANDLERS = {
  'factory.list': (s) => factoriesOf(s),
  // The phone (BLG-1682) gets only what its Join a Factory shows of the factory it joined.
  'factory.join': (s, typed) => {
    const answer = factoryCall(s, 'factory.join', [typed]);
    if (!fromPhone()) return answer;
    return Promise.resolve(answer as Promise<{ ok: boolean; factory?: FactoryView; error?: string }>).then((a) => (a.ok && a.factory ? { ok: true, factory: phoneJoined(a.factory) } : a));
  },
  'factory.leave': via('factory.leave'),
  'factory.invite': via('factory.invite'),
  'factory.requests.approve': via('factory.requests.approve'),
  'factory.requests.decline': via('factory.requests.decline'),
  'factory.members.setRole': via('factory.members.setRole'),
  'factory.members.remove': via('factory.members.remove'),
  'factory.rename': via('factory.rename'),
  'factory.setIcon': via('factory.setIcon'),
  // On this Mac: the server files build:pre made, and sending one; the rest is the factory's (BLG-1651).
  'factory.update': async (s, fid, step) => {
    if (hostOwnsUpdate(s)) return factoryCall(s, 'factory.update', [fid, step]);
    const { sendBuild, sendingTo, serverBuilds } = await import('../factory/update-send.js');
    const roots = (): string[] => s.store.getState().projects.flatMap((p) => [p.root, ...p.workspaces.map((w) => w.path)]).filter((x): x is string => Boolean(x));
    if (step?.kind === 'builds') return serverBuilds(roots());
    if (step?.kind === 'file') return sendBuild(fid, step.path, serverBuilds(roots()), (next) => Promise.resolve(factoryCall(s, 'factory.update', [fid, next])));
    if (step?.kind === 'status') return sendingTo(fid) ?? factoryCall(s, 'factory.update', [fid, step]);
    return factoryCall(s, 'factory.update', [fid, step ?? { kind: 'stable' }]);
  },
  // Here, never sent to the factory: it doesn't answer. The demo has a command of its own.
  'factory.repair': async (s, fid, run) => {
    const demo = hostOwnsUpdate(s) ? (factoryCall(s, 'factory.repair', [fid, run]) as { host: string; command: string }) : undefined;
    if (!run) return { host: demo?.host ?? needMachines(s).factoryRepairHost(fid) };
    const { repairCommand } = await import('../machines/factory-repair.js');
    const command = demo?.command ?? repairCommand(run.host, belugaChannel() === 'pre' ? ['.beluga-pre', '.beluga'] : ['.beluga', '.beluga-pre']);
    const pty = s.workbench?.runInHome(`repair:${fid.slice(0, 16)}`, command, 'Repair over SSH', run.size);
    if (!pty) throw new Error('There’s no terminal here to run it in');
    if (!demo) needMachines(s).factoryRepairHost(fid, run.host);
    return { host: run.host, key: pty.id };
  },
  // Here too: it's this computer's Tailscale and its link.
  'factory.connect': (s, fid) => (hostOwnsUpdate(s) ? factoryCall(s, 'factory.connect', [fid]) : needMachines(s).connectFactory(fid)),
  'factory.access.set': via('factory.access.set'),
  'factory.knock': via('factory.knock'),
  'factory.knock.answer': via('factory.knock.answer'),
  'factory.claim': via('factory.claim'),
  'factory.release': via('factory.release'),
  'factory.signIn.start': via('factory.signIn.start'),
  'factory.signIn.paste': via('factory.signIn.paste'),
  'factory.signIn.remove': via('factory.signIn.remove'),
  'factory.github.signIn': via('factory.github.signIn'),
  'factory.github.signOut': via('factory.github.signOut'),
  'factory.git.identity': via('factory.git.identity'),
  'factory.runners.add': via('factory.runners.add'),
  'factory.runners.remove': via('factory.runners.remove'),
  'factory.queue.list': via('factory.queue.list'),
  'factory.queue.move': via('factory.queue.move'),
  'factory.queue.cancel': via('factory.queue.cancel'),
  'factory.queue.limits': via('factory.queue.limits'),
  'factory.unattended.set': via('factory.unattended.set'),
  'factory.takeOver': via('factory.takeOver'),
  'factory.item.ending': via('factory.item.ending'),
  'factory.pickUp': via('factory.pickUp'),
  'factory.upkeep.set': via('factory.upkeep.set'),
  'factory.setup.status': via('factory.setup.status'),
  'factory.setup.install': via('factory.setup.install'),
  'factory.setup.addProject': via('factory.setup.addProject'),
  'factory.setup.setVariable': via('factory.setup.setVariable'),
  'factory.setup.importEnv': via('factory.setup.importEnv'),
  'factory.drop.set': via('factory.drop.set'),
  'factory.drop.mine': via('factory.drop.mine'),
  'factory.drop.newAddress': via('factory.drop.newAddress'),
  'factory.runThere': via('factory.runThere'),
  'factory.task.doHere': via('factory.task.doHere'),
  'factory.follow': via('factory.follow'),
  'factory.unfollow': via('factory.unfollow'),
  'factory.sorting.set': via('factory.sorting.set'),
  'factory.chats.list': via('factory.chats.list'),
  'factory.chats.read': via('factory.chats.read'),
  'factory.chats.search': via('factory.chats.search'),
  'factory.chats.send': via('factory.chats.send'),
  'factory.chats.wait': via('factory.chats.wait'),
  'factory.slack.connect': via('factory.slack.connect'),
  'factory.startChat': via('factory.startChat'),
  'factory.slack.disconnect': via('factory.slack.disconnect'),
  'factory.slack.take': via('factory.slack.take'),
  'factory.slack.mine': via('factory.slack.mine'),
} satisfies FactoryHandlers;
