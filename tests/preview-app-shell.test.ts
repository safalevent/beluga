import { existsSync, mkdirSync, mkdtempSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { appDirOf, appShellOf, readShell } from '../src/preview/app.js';
import { expandGlobs } from '../src/preview/vite.js';
import { providersFor } from '../src/preview/providers.js';
import { PreviewManager } from '../src/preview/manager.js';
import { PreviewServer } from '../src/preview/server.js';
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
});

describe('Vite’s import.meta', () => {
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
});

describe('library providers, without a wrapper', () => {
  it('never twice: a router the project’s own files render is left to them', () => {
    w('web/src/Shell.tsx', 'export const Shell = () => <BrowserRouter><App /></BrowserRouter>;');
    expect(providersFor(['web/src/Shell.tsx', 'node_modules/react-router-dom/x.js'], root)).toEqual([]);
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

  it('draws a scene from the message, beside its file, writing nothing', async () => {
    const scene = "import { Badge } from './Badge';\nexport default function Scene() { return <Badge label=\"From the scene\" />; }";
    const opened = ok(await manager.open(root, { target: { kind: 'component', file: 'web/src/components/Badge.tsx' }, scene }));
    expect(opened.component?.name).toBe('Scene');
    expect((await get(`${opened.url.split('?')[0]}bundle.js`)).body).toContain('From the scene');
    expect(readdirSync(path.join(root, 'web/src/components')).some((f) => f.includes('scene'))).toBe(false);
  });
});
