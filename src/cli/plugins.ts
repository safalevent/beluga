import path from 'node:path';
import type { SocketClient } from '../ipc/socket-client.js';
import type { PluginsState } from '../plugins/model.js';
import type { Plugins } from '../plugins/plugins.js';
import { reportText } from '../plugins/tools.js';
import { type Exit, type Io } from './io.js';

/**
 * `beluga plugins`: the plugins there are, one read again after a change, and all of them (or one)
 * off when Beluga can't be used with them. Turning one on for the first time is not here: that is
 * done in the app, where it says what the plugin can do.
 */
export interface PluginBook {
  state(): PluginsState;
  add(from: string): Promise<{ readonly id: string }>;
  reload(id: string): Promise<unknown>;
  report(id: string): Promise<ReturnType<Plugins['report']>>;
  turnOff(id: string): Promise<unknown>;
  pause(on: boolean): Promise<unknown>;
}

export const pluginBookOf = (client: SocketClient): PluginBook => ({
  state: () => client.store.getDomain().plugins,
  add: (from) => client.call('plugins.add', from) as Promise<{ id: string }>,
  reload: (id) => client.call('plugins.reload', id),
  report: (id) => client.call('plugins.report', id) as Promise<ReturnType<Plugins['report']>>,
  turnOff: (id) => client.call('plugins.turnOff', id),
  pause: (on) => client.call('plugins.pause', on),
});

export async function plugins(book: PluginBook, sub: string, arg: string | undefined, io: Io): Promise<Exit | undefined> {
  const known = (): string | undefined => {
    if (arg && book.state().items.some((p) => p.id === arg)) return arg;
    io.err(arg ? `No plugin is called “${arg}”. \`beluga plugins\` lists them.\n` : `Which plugin? \`beluga plugins ${sub} <id>\`\n`);
    return undefined;
  };
  switch (sub) {
    case 'list': {
      const { items, paused } = book.state();
      if (!items.length) io.out('No plugins yet. Add one in Settings › Plugins, or with `beluga plugins add <folder or zip>`.\n');
      else io.out(`${items.map((p) => `  ${p.id}  ${p.status}  ${p.dir}${p.problems.length ? `  (${p.problems.length} problems: \`beluga plugins log ${p.id}\`)` : ''}`).join('\n')}\n${paused ? 'All plugins are paused. `beluga plugins on` brings them back.\n' : ''}`);
      return 0;
    }
    case 'add': {
      if (!arg) return io.err('Which folder or zip? `beluga plugins add <path>`\n'), 2;
      const { id } = await book.add(path.resolve(arg));
      io.out(`Added ${id}. Turn it on in the app: Settings › Plugins.\n`);
      return 0;
    }
    case 'reload':
    case 'log': {
      const id = known();
      if (!id) return 1;
      if (sub === 'reload') {
        await book.reload(id);
        await new Promise((r) => setTimeout(r, 1200));
      }
      const report = await book.report(id);
      io.out(`${reportText(report)}\n`);
      return report.view.status === 'broken' ? 1 : 0;
    }
    case 'off': {
      if (!arg) {
        await book.pause(true);
        io.out('All plugins are off. `beluga plugins on` brings them back.\n');
        return 0;
      }
      const id = known();
      if (!id) return 1;
      await book.turnOff(id);
      io.out(`${id} is off.\n`);
      return 0;
    }
    case 'on':
      await book.pause(false);
      io.out('Plugins are back as you had them.\n');
      return 0;
    default:
      return undefined;
  }
}
