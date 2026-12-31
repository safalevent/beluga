import { z } from 'zod';
import { BELUGA_REPO, PLUGIN_GUIDE } from '../plugins/guide.js';
import { tool, toolSuite } from './tool-kit.js';
import type { PluginTools } from './types.js';

/**
 * Your plugins as your agent's tools (server `beluga_plugins`, docs/plugins.md): make one, add one,
 * reload it after a change and see what went wrong. Turning one on, or saying yes to a new ability,
 * is not here: that is only yours, in Settings › Plugins.
 */

async function guarded(fn: () => string | Promise<string>): Promise<{ content: Array<{ type: 'text'; text: string }>; isError?: boolean }> {
  try {
    return { content: [{ type: 'text', text: await fn() }] };
  } catch (err) {
    return { content: [{ type: 'text', text: err instanceof Error ? err.message : String(err) }], isError: true };
  }
}

const id = z.string().min(1).max(40).describe('The plugin’s id (plugin_list has them)');

export function createPluginTools(plugins: PluginTools) {
  return toolSuite({
    name: 'beluga_plugins',
    version: '0.1.0',
    tools: [
      tool('plugin_guide', 'How to write a Beluga plugin: the manifest, styles, the page API and mods, in one page. Read it before you make or change a plugin.', {}, () => guarded(() => PLUGIN_GUIDE)),
      tool('plugin_list', 'The user’s Beluga plugins, one per line: id, name, on or off, its folder, and how many problems it has.', {}, () => guarded(() => plugins.list())),
      tool('plugin_status', 'How one plugin is: on or off, what it can do and what still needs the user’s yes, what went wrong (its manifest, pages, mod, programs), and the last lines its programs printed. Look at it after each reload.', { id }, (a) => guarded(() => plugins.status(a.id))),
      tool('plugin_reload', 'Read a plugin’s folder again after you changed it. Its pages, styles, sidebar parts, programs and mod are swapped in the open window at once. Answers with its status.', { id }, (a) => guarded(() => plugins.reload(a.id))),
      tool('plugin_new', 'Make a new plugin that works, in a folder of its own, and add it to Beluga. It is off until the user turns it on in Settings › Plugins. Only for a change that is for this user: for one that everyone would want, an issue or a pull request for Beluga comes first.', { name: z.string().trim().min(1).max(40), parent: z.string().min(1).max(4096).optional().describe('Another folder to put it in, when the user names one: a full path, or ~/…') }, (a) => guarded(() => plugins.create(a.name, a.parent))),
      tool('plugin_data', 'What a plugin keeps in Beluga (beluga.storage): how much and under which keys, or the value of one key. Look before you change how a plugin keeps things, so what the user has there still works.', { id, key: z.string().min(1).max(200).optional() }, (a) => guarded(() => plugins.data(a.id, a.key))),
      tool('plugin_add', 'Add a plugin to Beluga from its folder (read where it is) or its zip. It is off until the user turns it on in Settings › Plugins, where they see what it can do.', { path: z.string().min(1).max(4096).describe('The folder with beluga-plugin.json, or a .zip: a full path, or ~/…') }, (a) => guarded(() => plugins.add(a.path))),
    ],
  });
}

/** What your agent is told when it has these tools. */
export const PLUGINS_APPEND =
  '\n\nBeluga plugins (mcp__beluga_plugins__*): a plugin is a folder that changes the Beluga app (its look, sidebar, pages, or anything with a mod). ' +
  `When the user wants Beluga itself to be different, ask them one question first, unless they said it already: would everyone want this in Beluga, or is it only for them? For everyone: encourage an issue or a pull request on ${BELUGA_REPO}. Write the text or the change with them, and send it only when they say so. Only for them: make a plugin with plugin_new. ` +
  'To work on a plugin, read plugin_guide first, change the files, call plugin_reload, and look at what it answers. ' +
  'You can make, add and reload plugins. Only the user turns one on, or says yes to what it can do, in Settings › Plugins: ask them to.';
