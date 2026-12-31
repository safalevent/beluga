import type { AppState, View } from '@beluga/core/store.js';
import type { Method } from '@beluga/ipc/api.js';
import type { SocketClient } from '@beluga/ipc/socket-client.js';
import type { PluginView } from '@beluga/plugins/model.js';
import { OWN_PLACES, type OwnPlace } from '@beluga/plugins/manifest.js';
import { workspaceSignal } from '../layout/attention-model.js';
import type { Actions } from '../lib/actions.js';
import { toast } from '../lib/beluga.js';
import { type NativeSheet, currentSheet, openSheet, whenSheetGoes } from '../lib/sheets.js';
import { openExternal } from '../lib/system.js';
import { setPrefs } from '../lib/prefs.js';
import { setBadge } from './badges.js';
import { pluginMode } from './places.js';
import { shareTitle, shareWords } from './share-words.js';
import { tellStored } from './stored.js';

/**
 * What a plugin can ask of Beluga, one function each (docs/plugins.md, "The page API"). Its pages
 * reach these over postMessage (PluginFrame.tsx), its mod by calling them (mods.ts). A page has only
 * what you agreed to: the checks are here, in the window, never in the page.
 */

export interface CallsFor {
  readonly client: SocketClient;
  readonly actions: Actions;
  readonly plugin: string;
  /** The page nobody sees (`background`). */
  readonly hidden?: boolean;
  /** Who this is among the plugin's pages: the others hear what it stores. */
  readonly me: string;
  /** A mod already runs as the window: nothing to check. */
  readonly trusted?: true;
}

const viewOf = (o: CallsFor): PluginView => {
  const { plugins } = o.client.store.getState();
  const p = plugins.items.find((x) => x.id === o.plugin);
  if (!p || p.status !== 'on' || plugins.paused) throw new Error('This plugin is off');
  return p;
};

/** Never for a page, whatever it was allowed: a plugin can't turn plugins on, say yes for you, or hold your account. */
const NEVER = /^(plugins|account|external|web|companion)\./;
const NEVER_ALSO: ReadonlySet<string> = new Set(['host.answerApproval', 'session.quit', 'machines.pair.allow', 'env.reveal']);

/** Whether the manifest names the address's place (`https://*.example.com` stands for any name under it). */
export function namedBy(network: readonly string[], url: string): boolean {
  try {
    const to = new URL(url);
    return network.some((n) => {
      const [scheme, host] = n.toLowerCase().split('://') as [string, string];
      return `${scheme}:` === to.protocol && (host.startsWith('*.') ? to.host.endsWith(host.slice(1)) : to.host === host);
    });
  } catch {
    return false;
  }
}

const text = (v: unknown, what: string, max = 20_000): string => {
  if (typeof v !== 'string' || !v.trim()) throw new Error(`${what} is missing`);
  if (v.length > max) throw new Error(`${what} is too long`);
  return v;
};
const optional = (v: unknown, what: string): string | undefined => (v === undefined || v === null ? undefined : text(v, what, 200));
const record = (v: unknown): Record<string, unknown> => (typeof v === 'object' && v !== null ? (v as Record<string, unknown>) : {});

/** Your projects and chats as a page sees them: names and states, never what was said. */
export function snapshotOf(state: AppState): { readonly projects: readonly object[]; readonly chats: readonly object[] } {
  return {
    projects: state.projects.filter((p) => p.root).map((p) => ({ id: p.id, name: p.name, root: p.root })),
    chats: state.projects.flatMap((p) =>
      p.workspaces
        .filter((w) => !w.archived)
        .map((w) => {
          const s = workspaceSignal(state, w);
          return { id: w.id, title: w.name, ...(p.root ? { project: p.id } : {}), kind: w.kind, working: s.working, waiting: Boolean(s.need) };
        }),
    ),
  };
}

/** Where `beluga.open` goes. */
function open(o: CallsFor, raw: unknown): void {
  const to = record(raw);
  if (to.screen !== undefined) {
    const screen = text(to.screen, 'The screen', 40);
    if (!viewOf(o).manifest?.screens.some((s) => s.id === screen)) throw new Error(`There is no screen called ${screen}`);
    const projectId = optional(to.project, 'The project');
    return o.actions.run({ type: 'view', view: { kind: 'plugin', plugin: o.plugin, screen, ...(projectId ? { projectId } : {}) } });
  }
  if (to.chat !== undefined) return o.actions.run({ type: 'open_ws', id: text(to.chat, 'The chat', 200), tab: 'chat' });
  if (to.place !== undefined) {
    const place = text(to.place, 'The place', 40);
    const own = (OWN_PLACES as readonly string[]).includes(place) ? (place as OwnPlace) : undefined;
    setPrefs({ sidebar: true, sidebarMode: own ?? pluginMode(o.plugin, place) });
    const page: Partial<Record<OwnPlace, View>> = { chats: { kind: 'overview' }, sentinel: { kind: 'dashboard' }, files: { kind: 'files' }, work: { kind: 'tasks' } };
    if (own) o.actions.run({ type: 'view', view: page[own]! });
    return;
  }
  throw new Error('open takes { screen }, { chat } or { place }');
}

export type Calls = Readonly<Record<string, (...args: readonly unknown[]) => unknown>>;

/** After a no, how long a page's questions are a no with no dialog. */
const AGAIN_MS = 1500;

export function callsFor(o: CallsFor): Calls {
  let lastNo = 0;
  const { client } = o;
  const api = client.api;
  const need = (ability: 'read' | 'chats' | 'beluga' | 'team' | 'notify'): void => {
    // `beluga` is everything `chats` is, and more.
    if (o.trusted) return;
    const { abilities } = viewOf(o);
    if (!abilities.includes(ability) && !(ability === 'chats' && abilities.includes('beluga'))) throw new Error(`Add "${ability}" to "permissions" in beluga-plugin.json to use this`);
  };
  return {
    state: () => {
      need('read');
      return snapshotOf(client.store.getState());
    },
    open: (to) => open(o, to),
    openExternal: (url) => {
      const to = text(url, 'The address', 4000);
      if (!/^https?:\/\//i.test(to)) throw new Error('Only http and https addresses open');
      if (o.trusted || namedBy(viewOf(o).manifest?.network ?? [], to)) return openExternal(to);
      // An address can carry what the page knows: one the manifest doesn't name is yours to read first, and never a hidden page's to open.
      if (o.hidden) throw new Error('A background page can open only the addresses in "network"');
      if (currentSheet()) throw new Error('Something else is open in Beluga');
      openSheet({ kind: 'confirm', title: `${viewOf(o).name} wants to open a web page`, message: to, confirm: 'Open', run: () => void openExternal(to) });
    },
    toast: (words, tone) => toast(client, text(words, 'The text', 300), tone === 'success' || tone === 'warn' || tone === 'error' ? tone : 'info'),
    badge: (place, value) => {
      const id = text(place, 'The place', 40);
      if (!viewOf(o).manifest?.sidebar?.places.some((p) => p.id === id)) throw new Error(`There is no place called ${id}`);
      setBadge(pluginMode(o.plugin, id), typeof value === 'number' && value > 0 ? Math.floor(value) : 0);
    },
    /** Whether its page may show a chat (`chats`), and add a note to what you send in it (`beluga`: it goes as you). */
    mayShowChat: (noted) => need(noted ? 'beluga' : 'chats'),
    confirm: (question) => {
      const q = question as { title: string; message: string; confirm: string; destructive?: boolean };
      // Never over a sheet of yours, and not again right after your no.
      if (currentSheet() || Date.now() - lastNo < AGAIN_MS) return false;
      const { name } = viewOf(o);
      return new Promise<boolean>((resolve) => {
        let yes = false;
        const sheet: NativeSheet = { kind: 'confirm', title: q.title, message: `${q.message}${q.message ? '\n\n' : ''}Asked by ${name}, a plugin.`, confirm: q.confirm, ...(q.destructive ? { destructive: true } : { icon: 'info' as const }), run: () => ((yes = true), resolve(true)) };
        openSheet(sheet);
        // Closed with no yes: a no, after the yes had its turn.
        whenSheetGoes(sheet, () =>
          setTimeout(() => {
            if (!yes) lastNo = Date.now();
            resolve(false);
          }, 50),
        );
      });
    },
    'storage.all': () => api.plugins.stored(o.plugin),
    'storage.get': async (key) => ((await api.plugins.stored(o.plugin)) as Record<string, unknown>)[text(key, 'The key', 200)],
    'storage.set': async (key, value) => {
      const name = text(key, 'The key', 200);
      await api.plugins.store(o.plugin, name, (value ?? null) as never);
      tellStored({ plugin: o.plugin, key: name, from: o.me });
    },
    team: (name, args, project) => {
      const call = text(name, 'The call', 40);
      need(call === 'notify' ? 'notify' : 'team');
      return api.plugins.team(o.plugin, optional(project, 'The project') ?? null, call, (Array.isArray(args) ? args : []) as never, o.me);
    },
    /** The question is Beluga's, and so is the yes. */
    'team.share': async (project) => {
      need('team');
      const id = text(project, 'The project', 200);
      const share = client.store.getState().plugins.team?.shares.find((s) => s.plugin === o.plugin && s.project === id);
      if (!share || share.state === 'on') return share?.state === 'on';
      if (currentSheet() || Date.now() - lastNo < AGAIN_MS) return false;
      const plugin = viewOf(o).name;
      const yes = await new Promise<boolean>((resolve) => {
        const sheet: NativeSheet = { kind: 'confirm', title: shareTitle(plugin, client.store.getState().projects.find((p) => p.id === id)?.name ?? 'this project'), message: shareWords(plugin, share.people), confirm: 'Share', icon: 'people', run: () => resolve(true) };
        openSheet(sheet);
        whenSheetGoes(sheet, () => setTimeout(() => resolve(false), 50));
      });
      if (!yes) lastNo = Date.now();
      else await api.plugins.share(o.plugin, id, true);
      return yes;
    },
    'chats.start': (raw) => {
      need('chats');
      const c = record(raw);
      const project = optional(c.project, 'The project');
      return api.plugins.say(o.plugin, project ? { project } : {}, text(c.text, 'The text'));
    },
    'chats.send': (chat, words) => {
      need('chats');
      return api.plugins.say(o.plugin, { chat: text(chat, 'The chat', 200) }, text(words, 'The text'));
    },
    'program.start': (id, project) => api.plugins.startProgram(o.plugin, text(id, 'The program', 40), optional(project, 'The project')),
    'program.stop': (id, project) => api.plugins.stopProgram(o.plugin, text(id, 'The program', 40), optional(project, 'The project')),
    call: (method, args) => {
      need('beluga');
      const name = text(method, 'The method', 100);
      if (!o.trusted && (NEVER.test(name) || NEVER_ALSO.has(name))) throw new Error(`${name} is not for plugins`);
      return (client.call as (m: Method, ...a: unknown[]) => Promise<unknown>)(name as Method, ...(Array.isArray(args) ? args : []));
    },
    log: (_level, words) => {
      if (_level === 'error') void api.plugins.note(o.plugin, o.trusted ? 'mod' : 'page', String(words).slice(0, 4000)).catch(() => undefined);
      else console.info(`[${o.plugin}]`, words);
    },
  };
}
