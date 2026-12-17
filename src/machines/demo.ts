import type { DomainState } from '../core/store.js';
import type { AppUpdateProgress } from './app-update.js';
import type { MachineInfo } from './info.js';
import type { MachineView } from './machines.js';

/**
 * The demo's computers (BLG-779), for the e2e tests and GIFs: a Mac mini at home that is your
 * Always On, and a server on AWS. Their figures sway a little over time, as real ones do. The AWS
 * server runs one of the demo's own worktrees (bob-api's webhook-retries), so opening it from there
 * streams exactly as a local demo worktree does.
 */

const HOUR = 3_600_000;

/** A gentle wave between `lo` and `hi`, the same at the same time (two decimals). */
const wave = (now: number, lo: number, hi: number, periodMs: number, phase = 0): number => Math.round((lo + ((hi - lo) * (1 + Math.sin((now / periodMs) * 2 * Math.PI + phase))) / 2) * 100) / 100;

const usage = (now: number, fiveHour: number, week: number) => ({ plan: 'max', fiveHour: { pct: fiveHour, resetsAt: now + 2 * HOUR }, week: { pct: week, resetsAt: now + 3 * 24 * HOUR }, updatedAt: now - 60_000 });

/** The demo worktree the build-box runs: bob-api's webhook-retries, by its conversation. */
function awsWork(state: Pick<DomainState, 'projects'>): NonNullable<MachineInfo['work']> {
  const api = state.projects.find((p) => p.name === 'bob-api');
  const ws = api?.workspaces.find((w) => w.name === 'webhook-retries');
  return api && ws ? [{ project: api.name, worktree: ws.name, channel: `ws:${ws.id}` }] : [];
}

/** The demo plan the Windows PC runs (BLG-1447): bob-api's card checkout, by its conversation. */
export const DEMO_PC_PLAN = 'Card checkout for launch';
function pcWork(state: Pick<DomainState, 'projects'> & Partial<Pick<DomainState, 'plans'>>): NonNullable<MachineInfo['work']> {
  const plan = state.plans?.plans.find((p) => p.body?.title === DEMO_PC_PLAN && !p.movedTo);
  const api = state.projects.find((p) => p.name === 'bob-api');
  const home = plan?.home.startsWith('ws:') ? api?.workspaces.find((w) => `ws:${w.id}` === plan.home) : undefined;
  return api && plan && home ? [{ project: api.name, worktree: home.name, channel: plan.home }] : [];
}

/** The demo's Mac mini: its Always On to begin with (BLG-796). */
export const DEMO_ALWAYS_ON = { id: 'de30a1c0ffee0001', name: 'Mac mini at home' } as const;

/** The demo's computers' ids (the demo daemon serves their pages itself). */
const DEMO_IDS: ReadonlySet<string> = new Set([DEMO_ALWAYS_ON.id, 'de30a1c0ffee0002', 'de30a1c0ffee0004']);
/** The demo's build-box (a computer on AWS). */
export const DEMO_BUILD_BOX = 'de30a1c0ffee0002';

/**
 * The one-you scene (BLG-1351, demo-scene.ts): your MacBook Air is a peer, and the build-box is
 * offline once `offline` says so. Undefined: the demo as always.
 */
export interface OneYouScene {
  readonly offline: boolean;
  /** Your Windows PC runs an older Beluga (BLG-1433), and when Update It was asked of it. */
  readonly pcOlder?: boolean;
  readonly pcUpdateAt?: number;
}

/** How the demo PC's update plays out after Update It (ms from the ask): look, download, install, restart. */
const PC_UPDATE = { download: 1_500, install: 6_000, restart: 8_000, back: 10_000 } as const;

/** The demo PC on an older Beluga, and its update as it goes (BLG-1433). */
function pcUpdating(pc: MachineView, now: number, at: number | undefined): MachineView {
  const t = at === undefined ? -1 : now - at;
  if (t >= PC_UPDATE.back) return pc;
  const info = pc.info!;
  const appUpdate: AppUpdateProgress | undefined =
    t < 0 ? undefined
    : t < PC_UPDATE.download ? { phase: 'checking', at: now }
    : t < PC_UPDATE.install ? { phase: 'downloading', version: '0.6.2', progress: Math.min(1, (t - PC_UPDATE.download) / (PC_UPDATE.install - PC_UPDATE.download)), at: now }
    : { phase: 'installing', version: '0.6.2', at: at! + PC_UPDATE.install };
  return {
    ...pc,
    version: '0.6.0',
    skew: 'older',
    readOnly: true,
    // As versions.ts skewWords says it for a device whose app updates from here.
    note: `${pc.name} runs an older Beluga (0.6.0): Update It to work there again.`,
    update: 'computer',
    ...(t >= PC_UPDATE.restart ? { status: 'offline' as const } : {}),
    info: { ...info, version: '0.6.0', ipc: Math.max(0, (info.ipc ?? 1) - 1), updatesApp: true, ...(appUpdate ? { appUpdate } : {}) },
  };
}

/** The demo's MacBook Air in the one-you scene: a peer of yours, which drives this Mac and is driven by it. */
function demoPeer(now: number): MachineView {
  return {
    id: 'de30a1c0ffee0003',
    name: 'MacBook Air',
    platform: 'macos',
    version: '0.6.2',
    pairedAt: now - 2 * 24 * HOUR,
    lastSeen: now - 3_000,
    status: 'online',
    skew: 'same',
    rttMs: Math.round(wave(now, 8, 16, 80_000, 1)),
    peer: true,
    kind: 'macbook',
  };
}
/**
 * The demo's Windows PC in the one-you scene (BLG-1426): your other developer computer, a peer like
 * the MacBook Air, so the walkthrough shows a Mac and a Windows PC side by side.
 */
export const DEMO_PC = 'de30a1c0ffee0004';
function demoPc(now: number, work: NonNullable<MachineInfo['work']> = []): MachineView {
  return {
    id: DEMO_PC,
    name: 'Kayra’s PC',
    platform: 'windows',
    version: '0.6.2',
    pairedAt: now - 24 * HOUR,
    lastSeen: now - 2_000,
    status: 'online',
    skew: 'same',
    rttMs: Math.round(wave(now, 4, 9, 70_000, 2)),
    peer: true,
    kind: 'windows',
    info: {
      at: now - 2_000,
      version: '0.6.2',
      ipc: 1,
      kind: 'windows',
      cpus: 24,
      loadPerCore: wave(now, 0.12, 0.3, 100_000, 1.5),
      memory: { freeGB: wave(now, 30, 38, 240_000), totalGB: 64 },
      disk: { freeGB: 702.4, totalGB: 2000 },
      agentsRunning: work.length,
      runtimes: [{ id: 'claude', state: 'ready', usage: usage(now, 18, 41) }],
      gh: 'signed_in',
      mcp: [{ name: 'github', from: 'user' }],
      projects: [{ name: 'bob-api', origin: 'git@github.com:kayraucklnc/bob-api.git' }],
      // It runs the demo's plan (BLG-1447): its page opens from here as a computer's would.
      work,
    },
  };
}
export const isDemoMachine = (id: string): boolean => DEMO_IDS.has(id);

export function demoMachines(state: Pick<DomainState, 'projects'> & Partial<Pick<DomainState, 'plans'>>, now = Date.now(), scene?: OneYouScene): MachineView[] {
  const origin = (name: string): string => `git@github.com:kayraucklnc/${name}.git`;
  const work = awsWork(state);
  const all: MachineView[] = [
    {
      id: DEMO_ALWAYS_ON.id,
      name: DEMO_ALWAYS_ON.name,
      platform: 'macos',
      version: '0.6.2',
      pairedAt: now - 21 * 24 * HOUR,
      lastSeen: now - 4_000,
      status: 'online',
      skew: 'same',
      rttMs: Math.round(wave(now, 14, 26, 90_000)),
      alwaysOn: true,
      kind: 'mac-mini',
      info: {
        at: now - 4_000,
        version: '0.6.2',
        ipc: 1,
        kind: 'mac-mini',
        cpus: 10,
        loadPerCore: wave(now, 0.08, 0.22, 120_000),
        memory: { freeGB: wave(now, 18.5, 21, 300_000, 1), totalGB: 32 },
        disk: { freeGB: 412.6, totalGB: 1000 },
        agentsRunning: 0,
        runtimes: [
          { id: 'claude', state: 'ready', usage: usage(now, 18, 41) },
          { id: 'codex', state: 'ready' },
        ],
        gh: 'signed_in',
        mcp: [
          { name: 'github', from: 'user' },
          { name: 'linear', from: 'user' },
        ],
        projects: [
          { name: 'landing', origin: origin('landing') },
          { name: 'bob-api', origin: origin('bob-api') },
        ],
        work: [],
      },
    },
    {
      id: 'de30a1c0ffee0002',
      name: 'build-box',
      platform: 'linux',
      version: '0.6.2',
      pairedAt: now - 6 * 24 * HOUR,
      lastSeen: now - 9_000,
      status: 'online',
      skew: 'same',
      rttMs: Math.round(wave(now, 58, 84, 75_000, 2)),
      kind: 'aws',
      region: 'eu-west-1',
      ssh: 'ubuntu@aws-server',
      info: {
        at: now - 9_000,
        version: '0.6.2',
        ipc: 1,
        kind: 'aws',
        region: 'eu-west-1',
        cpus: 16,
        loadPerCore: wave(now, 0.46, 0.71, 60_000, 0.5),
        memory: { freeGB: wave(now, 22, 27.5, 200_000), totalGB: 64 },
        disk: { freeGB: 168.2, totalGB: 250 },
        agentsRunning: work.length || 1,
        runtimes: [
          { id: 'claude', state: 'ready', usage: usage(now, 63, 72) },
          { id: 'codex', state: 'signed_out' },
        ],
        // No gh there yet: its row offers Set Up (BLG-1408).
        gh: 'missing',
        mcp: [{ name: 'github', from: 'user' }],
        projects: [{ name: 'bob-api', origin: origin('bob-api') }],
        work,
      },
    },
  ];
  if (!scene) return all;
  // The build-box went offline: what you send it waits here (machines/outbox.ts).
  return [...(scene.offline ? all.map((m) => (m.id === DEMO_BUILD_BOX ? { ...m, status: 'offline' as const, lastSeen: now - 2 * 60_000 } : m)) : all), demoPeer(now), scene.pcOlder ? pcUpdating(demoPc(now), now, scene.pcUpdateAt) : demoPc(now, pcWork(state))];
}
