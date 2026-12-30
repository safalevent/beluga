import type { Mesh } from '../../net/mesh/mesh.js';
import { blackbox } from '../blackbox/recorder.js';
import { belugaEnv } from '../beluga-env.js';
import { syncOf } from '../board/sync/sync.js';
import { belugaHome } from '../home.js';
import { runGhCli } from '../issues/gh.js';
import { watchNetwork } from '../network.js';
import { sentinelOf } from '../sentinel/registry.js';
import type { Session } from '../session.js';
import { isRealProject } from '../slack/launch.js';
import type { Store } from '../store.js';
import type { WebFetch } from './connector.js';
import { talkHolds } from '../../factory/talk-home.js';
import { seedDemoOutside } from './demo.js';
import { outsideFile } from './files.js';
import type { RepoChoice } from './model.js';
import { OutsideService } from './service.js';

/**
 * Start the connectors for the daemon (docs/outside.md): what is connected from ~/.beluga/outside.json,
 * the pod for the answers, your computers for who listens. The demo's are pretend: no call leaves it.
 */

/** The network comes up in this time after a start, or doesn't. */
const NETWORK_MS = 20_000;
/** What another computer of yours says as it links is here by then. */
const SAY_MS = 5_000;

interface Here {
  readonly service: OutsideService;
  readonly choices: () => Promise<RepoChoice[]>;
}

const all = new WeakMap<object, Here>();
export const outsideOf = (session: object): OutsideService | undefined => all.get(session)?.service;
export function needOutside(session: object): Here {
  const here = all.get(session);
  if (!here) throw new Error('Whales answer elsewhere only from the Beluga desktop app (its daemon)');
  return here;
}

const fetchOut: WebFetch = (url, init) => fetch(url, { ...init, redirect: 'error' });

export function launchOutside(host: { readonly session: Session; readonly store: Store; readonly demo: boolean }): () => void {
  const { session, store, demo } = host;
  let mesh: Mesh | undefined;
  const repoOf: ConstructorParameters<typeof OutsideService>[0]['repoOf'] = async (id) => {
    const p = store.getState().projects.find((x) => x.id === id && isRealProject(x));
    if (!p) return undefined;
    if (demo) return { host: 'github.com', owner: 'acme', repo: p.name, url: `https://github.com/acme/${p.name}` };
    return session.workspaces?.mainSync.githubRepo(id);
  };
  const linearBase = belugaEnv('LINEAR_API');
  // Your other computers may have read on since this one was last on: they say so as they link.
  const startedAt = Date.now();
  let linkedAt: number | undefined;
  const settling = (): boolean => !demo && service.kept().others === true && (linkedAt === undefined ? Date.now() - startedAt < NETWORK_MS : Date.now() - linkedAt < SAY_MS);
  const service: OutsideService = new OutsideService({
    file: demo ? null : outsideFile(belugaHome()),
    dispatch: (outside) => store.dispatch({ type: 'outside', outside }),
    whales: () => store.getState().sentinel.items,
    hear: async (ask) => sentinelOf(session)?.heardOutside(ask),
    gh: runGhCli,
    repoOf,
    fetch: fetchOut,
    boardKey: () => syncOf(session).anyLinearKey(),
    ...(linearBase ? { linearBase } : {}),
    own: () => mesh && { address: mesh.deviceAddress, send: (channel, payload, to) => void mesh?.sendOwn(channel, payload, to) },
    log: (line) => blackbox.record('log', `whales elsewhere: ${line}`),
    holds: () => settling() || talkHolds(session, service.kept().talk?.factory),
    twice: () => Boolean(service.kept().talk?.factory),
    pretend: demo,
  });

  const onOwn = (e: { readonly from: string; readonly channel: string; readonly payload: unknown }): void => service.heardOwn(e.from, e.channel, e.payload);
  const onSibling = (e: { readonly address: string; readonly up: boolean }): void => service.sibling(e.address, e.up);
  const leave = (): void => {
    mesh?.off('own', onOwn);
    mesh?.off('sibling', onSibling);
  };
  const unwatch = watchNetwork(session, (net) => {
    leave();
    mesh = net?.mesh;
    if (mesh) linkedAt ??= Date.now();
    mesh?.on('own', onOwn);
    mesh?.on('sibling', onSibling);
    service.networkUp();
  });

  // A whale was let somewhere, taken out, or deleted.
  let items = store.getState().sentinel.items;
  const off = store.subscribe(() => {
    const now = store.getState().sentinel.items;
    if (now === items) return;
    items = now;
    service.refresh();
  });

  const choices = async (): Promise<RepoChoice[]> => {
    const projects = store.getState().projects.filter(isRealProject);
    const found = await Promise.all(projects.map(async (p) => ({ p, repo: await repoOf(p.id).catch(() => undefined) })));
    return found.flatMap(({ p, repo }) => (repo?.host === 'github.com' ? [{ projectId: p.id, project: p.name, name: `${repo.owner}/${repo.repo}` }] : []));
  };
  all.set(session, { service, choices });
  service.start();
  const unseed = demo ? seedDemoOutside(store, session, service) : undefined;
  return () => {
    unseed?.();
    off();
    unwatch();
    leave();
    service.stop();
    all.delete(session);
  };
}
