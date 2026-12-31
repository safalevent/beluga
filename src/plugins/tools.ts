import type { PluginTools } from '../agent/types.js';
import { abilityWords } from './manifest.js';
import type { PluginStatus } from './model.js';
import type { Plugins } from './plugins.js';

/** Your plugins in words, for your agent (agent/plugin-tools.ts) and the command line (cli/plugins.ts). */

const STATUS: Readonly<Record<PluginStatus, string>> = {
  on: 'on',
  off: 'off (the user turns it on in Settings › Plugins)',
  asks: 'waits for the user: it can do more than they said yes to (Settings › Plugins)',
  broken: 'broken: it can’t be read',
};

export function reportText({ view, programLog }: ReturnType<Plugins['report']>): string {
  const can = abilityWords(view.abilities).map((a) => a.title);
  const asks = abilityWords(view.asks).map((a) => a.title);
  return [
    `${view.name} (${view.id}): ${STATUS[view.status]}`,
    `Folder: ${view.dir}${view.source === 'zip' ? ' (from a zip)' : ''}`,
    can.length ? `Can: ${can.join('; ')}` : 'Can: change how Beluga looks and add its own pages',
    ...(view.status === 'asks' ? [`Not allowed yet: ${asks.join('; ')}`] : []),
    ...view.programs.map((p) => `Program ${p.program}${p.project ? ` for ${p.project}` : ''}: ${p.state}${p.url ? ` at ${p.url}` : ''}${p.error ? ` (${p.error})` : ''}`),
    view.problems.length ? `Problems:\n${view.problems.map((p) => `- ${p.from}: ${p.text}`).join('\n')}` : 'No problems.',
    ...(programLog.length ? [`Programs printed:\n${programLog.join('\n')}`] : []),
  ].join('\n');
}

/** What one answer has of what a plugin keeps. */
const MAX_DATA = 20_000;
const clip = (text: string): string => (text.length > MAX_DATA ? `${text.slice(0, MAX_DATA)}\n… (${text.length - MAX_DATA} more characters)` : text);

/** How long a reload waits for what its pages and mod say as they start again. */
const SETTLE_MS = 1200;

export function pluginToolsFor(plugins: Plugins, settleMs = SETTLE_MS): PluginTools {
  const status = (id: string): string => reportText(plugins.report(id));
  return {
    list: () => {
      const { items, paused } = plugins.state();
      if (!items.length) return 'No plugins yet. plugin_new makes one.';
      return [...(paused ? ['All plugins are paused by the user.'] : []), ...items.map((p) => `${p.id}: ${p.name} · ${STATUS[p.status]} · ${p.dir}${p.problems.length ? ` · ${p.problems.length} problem${p.problems.length === 1 ? '' : 's'}` : ''}`)].join('\n');
    },
    status,
    reload: async (id) => {
      const view = await plugins.reload(id);
      // The window draws it again now: an error there comes back within a moment.
      if (view.status === 'on') await new Promise((r) => setTimeout(r, settleMs));
      return `Reloaded.\n${status(id)}`;
    },
    create: async (name, parent) => {
      const made = await plugins.create(parent, name);
      return `Made ${made.dir}, a small plugin that works, with the guide in AGENTS.md. Its id is ${made.id}. Ask the user to turn it on in Settings › Plugins.`;
    },
    data: (id, key) => {
      if (key !== undefined) {
        const value = plugins.keptValue(id, key);
        return value === undefined ? `It keeps nothing under “${key}”.` : clip(JSON.stringify(value, null, 2));
      }
      const { bytes, keys } = plugins.kept(id);
      return keys.length ? `It keeps ${bytes} bytes. Keys:\n${clip(keys.join('\n'))}` : 'It keeps nothing yet.';
    },
    add: async (from) => {
      const { id, updated } = await plugins.add(from);
      return `${updated ? 'Read again' : 'Added'}.\n${status(id)}`;
    },
  };
}
