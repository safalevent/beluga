import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appDirOf, appShellOf, fontSetupOf, readShell, shellModule, tagClasses } from '../src/preview/app.js';
import { isTailwindEntry } from '../src/preview/project.js';
import { expandAssetUrls, expandGlobs, globRegex } from '../src/preview/vite.js';
import { AUTO_PROVIDERS, packageOfInput, providersFor, providersModule } from '../src/preview/providers.js';
import { PreviewManager } from '../src/preview/manager.js';
import { PreviewServer } from '../src/preview/server.js';
import { parsePreviewRef, previewTitle } from '../src/shared/preview/ref.js';
import { pickComponent } from '../src/shared/preview/props.js';
import { sampleProps } from '../src/shared/preview/samples.js';
import { renderProblem } from '../src/shared/preview/opened.js';
import { recentFrom } from '../packages/mac/src/components/preview/preview-memory.js';
import type { Field } from '../src/shared/preview/shape.js';
import type { PreviewResult } from '../src/shared/preview/opened.js';

/**
 * Live previews that look like the app: the app a component belongs to (a monorepo's web/), what
 * it loads around every screen (global styles, fonts, body classes), Vite's import.meta, library
 * providers given without a wrapper, scenes, and samples that don't trip a component up.
 */

let root: string;
const w = (rel: string, text: string): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};

beforeAll(() => {
  // Its real place (/var is /private/var): what the build reads is compared with real paths.
  root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-shell-')));
  w('package.json', '{"name":"mono","private":true}');
  // A Next app in web/: its root layout loads the global stylesheet, the fonts and body classes.
  w('web/package.json', '{"name":"web","dependencies":{"@acme/ui":"workspace:*"}}');
  w('web/src/app/globals.css', ':root { --brand: #3987e5; }\n');
  w('web/src/app/layout.tsx', `import { Inter, Geist_Mono } from 'next/font/google';
import localFont from 'next/font/local';
import './globals.css';
import s from './page.module.css';
const inter = Inter({ subsets: ['latin'], variable: '--font-inter' });
const mono = Geist_Mono({
  variable: '--font-mono',
});
export default function RootLayout({ children }) {
  return <html lang="en" className={\`\${inter.variable} dark\`}><body className="m-0 flex h-screen bg-app font-sans text-fg antialiased">{children}</body></html>;
}
`);
  w('web/src/components/Badge.tsx', 'export function Badge({ label }: { label: string }) { return <b>{label}</b>; }\n');
  // A shared package with no entry of its own: borrows the app that uses it.
  w('packages/ui/package.json', '{"name":"@acme/ui"}');
  w('packages/ui/src/styles.css', '/* Import after:\n * @import "tailwindcss";\n */\n.x{}\n');
  w('packages/ui/src/Button.tsx', 'export function Button() { return <button>Go</button>; }\n');
  // A Vite app: index.html starts src/main.tsx, which loads the styles.
  w('vite-app/package.json', '{"name":"vite-app"}');
  w('vite-app/index.html', '<!doctype html><html><body class="bg-zinc-50 text-zinc-900 overflow-hidden"><div id="root"></div><script type="module" src="/src/main.tsx"></script></body></html>');
  w('vite-app/src/main.tsx', "import './styles/tokens.css';\nimport s from './x.module.css';\nimport { App } from './App';\n");
  w('vite-app/src/styles/tokens.css', ':root { --bg: white; }\n');
  w('vite-app/src/fonts/a.woff2', 'x');
  w('vite-app/src/fonts/b.woff2', 'x');
  w('vite-app/src/fonts/skip.txt', 'x');
});

afterAll(() => rmSync(root, { recursive: true, force: true }));

describe('the app a component belongs to', () => {
  it('is the nearest folder with a package.json, inside the worktree', () => {
    expect(appDirOf(root, path.join(root, 'web/src/components/Badge.tsx'))).toBe(path.join(root, 'web'));
    expect(appDirOf(root, path.join(root, 'loose/Thing.tsx'))).toBe(root);
    // The worktree as given may be a link to its real place (macOS's /var is /private/var).
    const given = root.replace(/^\/private\//, '/');
    expect(appDirOf(given, path.join(root, 'web/src/components/Badge.tsx'))).toBe(path.join(root, 'web'));
  });

  it('reads a Next root layout: its stylesheet, its fonts and the body classes that colour text', () => {
    const shell = readShell(root, path.join(root, 'web'));
    expect(shell.css).toEqual([path.join(root, 'web/src/app/globals.css')]);
    expect(shell.fonts?.code).toContain("import { Inter, Geist_Mono } from \"next/font/google\";");
    expect(shell.fonts?.code).toContain("Inter({ subsets: ['latin'], variable: '--font-inter' });");
    expect(shell.fonts?.code).toContain("Geist_Mono({\n  variable: '--font-mono',\n});");
    // Layout and size never come along (they'd cut or stretch the preview).
    expect(shell.bodyClass).toEqual(['bg-app', 'font-sans', 'text-fg', 'antialiased']);
    expect(shell.htmlClass).toEqual(['dark']);
  });

  it('reads a Vite app from index.html and the script it starts (never a CSS module)', () => {
    const shell = readShell(root, path.join(root, 'vite-app'));
    expect(shell.css).toEqual([path.join(root, 'vite-app/src/styles/tokens.css')]);
    expect(shell.bodyClass).toEqual(['bg-zinc-50', 'text-zinc-900']);
  });

  it('lends a shared package the shell of the app that uses it', () => {
    expect(appShellOf(root, path.join(root, 'packages/ui/src/Button.tsx')).dir).toBe(path.join(root, 'web'));
  });

  it('runs the shell as one module: styles first, then fonts, then the classes', () => {
    const mod = shellModule(readShell(root, path.join(root, 'web')));
    expect(mod.contents.indexOf('globals.css')).toBeLessThan(mod.contents.indexOf('next/font'));
    expect(mod.contents).toContain('document.body.classList.add(...["bg-app","font-sans","text-fg","antialiased"]);');
    expect(mod.dir).toBe(path.join(root, 'web/src/app'));
  });

  it('reads class names from JSX and HTML, static parts only', () => {
    expect(tagClasses('<body className={cn("bg-white", font.variable, "font-sans")}>', 'body')).toEqual(['bg-white', 'font-sans']);
    expect(tagClasses("<body class='dark:bg-black p-4'>", 'body')).toEqual(['dark:bg-black']);
    expect(tagClasses('<div className="bg-white">', 'body')).toEqual([]);
  });

  it('finds font setups made on import too (geist)', () => {
    expect(fontSetupOf("import { GeistSans } from 'geist/font/sans';\nimport x from 'y';")).toBe('import { GeistSans } from "geist/font/sans";\nvoid [GeistSans];');
    expect(fontSetupOf("import x from 'y';")).toBeUndefined();
  });

  it('never takes a comment that quotes Tailwind for Tailwind', () => {
    expect(isTailwindEntry('/* @import "tailwindcss"; */ .x {}')).toBe(false);
    expect(isTailwindEntry('@import "tailwindcss";')).toBe(true);
  });
});

describe('Vite’s import.meta', () => {
  it('matches globs as Vite does', () => {
    expect(globRegex('fonts/*.woff2').test('fonts/a.woff2')).toBe(true);
    expect(globRegex('fonts/*.woff2').test('fonts/deep/a.woff2')).toBe(false);
    expect(globRegex('**/*.{ts,tsx}').test('a/b/c.tsx')).toBe(true);
  });

  it('writes import.meta.glob out as the imports it means', () => {
    const dir = path.join(root, 'vite-app/src');
    const eager = expandGlobs(`const urls = import.meta.glob(["./fonts/*.woff2", "!./fonts/b.woff2"], { query: "?url", import: "default", eager: true });`, dir, root);
    expect(eager).toContain('import { default as __glob0 } from "./fonts/a.woff2?url";');
    expect(eager).toContain('({ "./fonts/a.woff2": __glob0 })');
    expect(eager).not.toContain('b.woff2');
    const lazy = expandGlobs(`const mods = import.meta.glob('./fonts/*.woff2');`, dir, root);
    expect(lazy).toContain('"./fonts/b.woff2": () => import("./fonts/b.woff2")');
    expect(expandGlobs('no globs here', dir, root)).toBeUndefined();
  });

  it('brings new URL(…, import.meta.url) along as the file', () => {
    expect(expandAssetUrls("const u = new URL('./logo.png', import.meta.url);")).toBe('import __asset0 from "./logo.png?url";\nconst u = new URL(__asset0, location.href);');
  });
});

describe('library providers, without a wrapper', () => {
  it('are the ones whose package the build put together', () => {
    expect(packageOfInput('../node_modules/@tanstack/react-query/build/index.js')).toBe('@tanstack/react-query');
    expect(packageOfInput('node_modules/react-router-dom/dist/index.js')).toBe('react-router-dom');
    expect(packageOfInput('src/App.tsx')).toBeUndefined();
    const picked = providersFor(['node_modules/@tanstack/react-query/x.js', 'node_modules/react-router/x.js', 'node_modules/react-router-dom/x.js'], root);
    expect(picked.map((p) => p.pkg)).toEqual(['react-router-dom', '@tanstack/react-query']);
  });

  it('never twice: a router the project’s own files render is left to them', () => {
    w('web/src/Shell.tsx', 'export const Shell = () => <BrowserRouter><App /></BrowserRouter>;');
    expect(providersFor(['web/src/Shell.tsx', 'node_modules/react-router-dom/x.js'], root)).toEqual([]);
  });

  it('wrap the component in one module, outermost first', () => {
    const mod = providersModule(AUTO_PROVIDERS.filter((p) => p.pkg === '@tanstack/react-query' || p.pkg === '@radix-ui/react-tooltip'));
    expect(mod).toContain('return h(__QCP, { client: __queries }, h(__TipProvider, { delayDuration: 200 }, children));');
    expect(providersModule([])).toBe('export default null;');
  });

  it('give an Expo screen its safe area, measured up front so it draws at once', () => {
    const picked = providersFor(['node_modules/react-native-safe-area-context/lib/module/index.js'], root);
    expect(picked.map((p) => p.pkg)).toEqual(['react-native-safe-area-context']);
    const mod = providersModule(picked);
    expect(mod).toContain(`import { SafeAreaProvider as __SafeArea } from 'react-native-safe-area-context';`);
    expect(mod).toContain('h(__SafeArea, { initialMetrics: __safeAreaMetrics }, children)');
    w('app/_layout.tsx', 'export default () => <SafeAreaProvider><Stack /></SafeAreaProvider>;');
    expect(providersFor(['app/_layout.tsx', 'node_modules/react-native-safe-area-context/x.js'], root)).toEqual([]);
  });
});

describe('samples that don’t trip a component up', () => {
  const field = (name: string, shape: Field['shape'], optional = true): Field => ({ name, optional, shape });

  it('leave styling hooks and a value the component keeps itself alone', () => {
    const fields = [field('className', { kind: 'string' }), field('value', { kind: 'string' }), field('defaultValue', { kind: 'string' }), field('onValueChange', { kind: 'function' }), field('title', { kind: 'string' })];
    expect(Object.keys(sampleProps(fields))).toEqual(['onValueChange', 'title']);
  });

  it('give each item of a list its own value', () => {
    const items = field('items', { kind: 'array', of: { kind: 'object', fields: [field('value', { kind: 'string' }, false), field('label', { kind: 'string' }, false)] } }, false);
    const out = sampleProps([items]).items as Array<{ value: string }>;
    expect(new Set(out.map((i) => i.value)).size).toBe(out.length);
  });

  it('draw the component named like its file when none is asked for', () => {
    const comps = [{ name: 'TooltipContent', isDefault: false, props: [] }, { name: 'Tooltip', isDefault: false, props: [] }];
    expect(pickComponent(comps, undefined, 'tooltip.tsx')?.name).toBe('Tooltip');
    expect(pickComponent(comps, undefined, 'other.tsx')?.name).toBe('TooltipContent');
  });

  it('say so when a component reaches server code', () => {
    const p = renderProblem('SetupGuide', 'x is not a function', 'at f\n[server packages: pg]');
    expect(p.title).toBe('SetupGuide reaches server code (pg)');
  });
});

describe('a scene', () => {
  const block = `web/src/components/Badge.tsx
note: In use
scene:
import { Badge } from './Badge';

export default function Scene() {
  return <div>
    <Badge label="New" />
  </div>;
}`;

  it('is everything after its line, as written', () => {
    const ref = parsePreviewRef(block)!;
    expect(ref.note).toBe('In use');
    expect(ref.scene).toContain('  return <div>\n    <Badge label="New" />');
    expect(previewTitle(ref)).toBe('Badge in use');
  });

  it('needs a default export, and a component file to stand beside', () => {
    expect(parsePreviewRef('src/A.tsx\nscene:\nconst x = 1;')?.scene).toBeUndefined();
    expect(parsePreviewRef('site/index.html\nscene:\nexport default function S() { return null; }')?.scene).toBeUndefined();
  });
});

describe('a long chat', () => {
  it('keeps previews of the last two turns live', () => {
    const mine = [true, false, true, false, false, true, false];
    expect(recentFrom(mine.length, (i) => mine[i]!)).toBe(2);
    expect(recentFrom(2, () => false)).toBe(0);
  });
});

const REACT = path.resolve('packages/mac/node_modules');
const haveReact = existsSync(path.join(REACT, 'react')) && existsSync(path.join(REACT, '@radix-ui/react-tooltip'));

describe.skipIf(!haveReact)('built end to end', () => {
  let manager: PreviewManager;
  const ok = (r: PreviewResult) => {
    if (!r.ok) throw new Error(`${r.kind}: ${r.title} ${r.forClaude ?? ''}`);
    return r;
  };
  const get = (url: string, headers: Record<string, string> = {}): Promise<{ status: number; body: string }> =>
    new Promise((resolve, reject) => {
      const req = request(url, { headers }, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
      });
      req.on('error', reject);
      req.end();
    });

  beforeAll(() => {
    symlinkSync(REACT, path.join(root, 'web', 'node_modules'));
    w('web/public/logo.svg', '<svg xmlns="http://www.w3.org/2000/svg"/>');
    w('web/src/components/Tip.tsx', "import * as T from '@radix-ui/react-tooltip';\nexport function Tip({ trigger }: { trigger: JSX.Element }) { return <T.Root><T.Trigger asChild>{trigger}</T.Trigger></T.Root>; }\n");
    w('web/src/components/Fonts.tsx', "const icons = import.meta.glob('./T*.tsx');\nexport default function Fonts() { return <i>{Object.keys(icons).length} {import.meta.env.MODE}</i>; }\n");
    manager = new PreviewManager(new PreviewServer(0), { idleMs: 0 });
  });
  afterAll(async () => manager.close());

  it('draws a sub-app’s component with that app’s global styles', async () => {
    const opened = ok(await manager.open(root, { target: { kind: 'component', file: 'web/src/components/Badge.tsx' } }));
    const css = await get(`${opened.url.split('?')[0]}bundle.css`);
    expect(css.body).toContain('--brand: #3987e5');
    const js = await get(`${opened.url.split('?')[0]}bundle.js`);
    expect(js.body).toContain('--font-inter');
    expect(js.body).toContain('bg-app');
  });

  it('serves the app’s public folder to its page, by the page’s address', async () => {
    const opened = ok(await manager.open(root, { target: { kind: 'component', file: 'web/src/components/Badge.tsx' } }));
    const origin = new URL(opened.url).origin;
    expect((await get(`${origin}/logo.svg`, { referer: opened.url })).status).toBe(200);
    expect((await get(`${origin}/logo.svg`)).status).toBe(404);
    expect((await get(`${origin}/package.json`, { referer: opened.url })).status).toBe(404);
    // Never out of public/ into the app's source.
    expect((await get(`${origin}/..%2Fsrc%2Fapp%2Fglobals.css`, { referer: opened.url })).status).toBe(404);
  });

  it('keeps ?raw and ?url inside the fence: never a secret, never outside the worktree', async () => {
    w('web/.env', 'TOKEN=secret');
    writeFileSync(path.join(root, '..', `${path.basename(root)}-key.txt`), 'not yours');
    w('web/src/components/Peek.tsx', "import t from '../../.env?raw';\nexport default function Peek() { return <b>{t}</b>; }\n");
    w('web/src/components/Reach.tsx', `import t from '../../../../${path.basename(root)}-key.txt?raw';
export default function Reach() { return <b>{t}</b>; }
`);
    for (const file of ['web/src/components/Peek.tsx', 'web/src/components/Reach.tsx']) {
      const r = await manager.open(root, { target: { kind: 'component', file } });
      expect(r).toMatchObject({ ok: false, title: expect.stringContaining('outside this worktree') });
    }
    rmSync(path.join(root, '..', `${path.basename(root)}-key.txt`), { force: true });
  });

  it('finds glob files by their real place: a link out of the worktree finds nothing', () => {
    const outside = mkdtempSync(path.join(os.tmpdir(), 'beluga-outside-'));
    writeFileSync(path.join(outside, 'secret.txt'), 'x');
    symlinkSync(outside, path.join(root, 'vite-app/src/linked'));
    expect(expandGlobs("import.meta.glob('./linked/*.txt', { eager: true })", path.join(root, 'vite-app/src'), root)).toBe('\n({  })');
    rmSync(outside, { recursive: true, force: true });
  });

  it('gives a Radix tooltip its provider, and an element where only an element will do', async () => {
    const opened = ok(await manager.open(root, { target: { kind: 'component', file: 'web/src/components/Tip.tsx' } }));
    const page = await get(opened.url);
    expect(page.body).toContain('"Tip":["trigger"]');
    expect((await get(`${opened.url.split('?')[0]}bundle.js`)).body).toContain('delayDuration:200');
  });

  it('builds Vite’s import.meta', async () => {
    const opened = ok(await manager.open(root, { target: { kind: 'component', file: 'web/src/components/Fonts.tsx' } }));
    const js = (await get(`${opened.url.split('?')[0]}bundle.js`)).body;
    expect(js).toContain('"./Tip.tsx"');
  });

  it('draws a scene from the message, beside its file, writing nothing', async () => {
    const scene = "import { Badge } from './Badge';\nexport default function Scene() { return <Badge label=\"From the scene\" />; }";
    const opened = ok(await manager.open(root, { target: { kind: 'component', file: 'web/src/components/Badge.tsx' }, scene }));
    expect(opened.component?.name).toBe('Scene');
    expect((await get(`${opened.url.split('?')[0]}bundle.js`)).body).toContain('From the scene');
    expect(readdirSync(path.join(root, 'web/src/components')).some((f) => f.includes('scene'))).toBe(false);
  });
});
