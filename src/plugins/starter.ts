import { PLUGIN_DOCS_URL, PLUGIN_GUIDE } from './guide.js';
import { MANIFEST_FILE } from './manifest.js';

/** The API on one page, where an agent that works in the folder reads it by itself. */
export const guideFiles = (): Readonly<Record<string, string>> => ({ 'AGENTS.md': PLUGIN_GUIDE, 'CLAUDE.md': '@AGENTS.md\n' });

/** As much of a name as fits under an icon: its first words, whole. */
function shortOf(name: string): string {
  const words = name.trim().split(/\s+/);
  const fits = words.map((_, i) => words.slice(0, i + 1).join(' ')).filter((x) => x.length <= 10);
  return fits.at(-1) ?? words[0]!.slice(0, 10);
}

/** What New Plugin puts in your folder: a small plugin that works, and the guide for your agent. */
export function starterFiles(id: string, name: string): Readonly<Record<string, string>> {
  const manifest = {
    id,
    name: name.slice(0, 40),
    version: '0.1.0',
    description: 'Made in Beluga.',
    permissions: ['read'],
    sidebar: { places: [{ id: 'home', label: shortOf(name), icon: 'sparkles', screen: 'home' }] },
    screens: [{ id: 'home', title: name.slice(0, 60), page: 'ui/home.html' }],
    commands: [{ id: 'open', title: `Go to ${name}`.slice(0, 60), screen: 'home' }],
  };
  return {
    [MANIFEST_FILE]: `${JSON.stringify(manifest, null, 2)}\n`,
    'ui/home.html': `<!doctype html>
<html>
  <head>
    <meta charset="utf-8" />
    <style>
      main { max-width: 640px; margin: 0 auto; padding: 32px 24px; }
      h1 { font-size: 1.5rem; margin: 0 0 4px; }
      p { color: var(--text-2); }
      li { padding: 6px 0; border-bottom: 0.5px solid var(--hairline); list-style: none; }
      ul { padding: 0; }
    </style>
  </head>
  <body>
    <main>
      <h1>It works</h1>
      <p>This page is ui/home.html. Say in the chat what you want here instead. No chat beside it? Click the wand in the toolbar.</p>
      <ul id="projects"></ul>
    </main>
    <script type="module">
      await beluga.ready;
      const draw = ({ projects }) => {
        document.querySelector('#projects').replaceChildren(
          ...projects.map((p) => Object.assign(document.createElement('li'), { textContent: p.name })),
        );
      };
      draw(await beluga.state());
      beluga.on('state', draw);
    </script>
  </body>
</html>
`,
    ...guideFiles(),
    'README.md': `# ${name}

A plugin for [Beluga](https://github.com/beluga-labs/beluga).

Open the plugin in Beluga, click the wand in the toolbar and say what to change.

By hand:

1. Change a file in this folder.
2. Reload the plugin: Settings › Plugins › Reload.

To share it, send this folder as a zip. The other person adds it in Settings › Plugins.

The API: ${PLUGIN_DOCS_URL}
`,
  };
}
