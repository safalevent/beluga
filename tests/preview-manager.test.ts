import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import { connect } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PreviewManager, worktreeFile } from '../src/preview/manager.js';
import { PREVIEW_HANDLERS } from '../src/ipc/preview-handlers.js';
import { PreviewServer } from '../src/preview/server.js';
import type { PreviewResult } from '../src/shared/preview/opened.js';
import type { Session } from '../src/core/session.js';

/**
 * Live previews end to end on this computer: a component built with esbuild against React (the
 * Mac app's own copy, linked in as the project's node_modules), served to its frame, rebuilt when
 * its file changes; an HTML page served with its files; and what's refused.
 */

const REACT = path.resolve('packages/mac/node_modules');
const haveReact = existsSync(path.join(REACT, 'react')) && existsSync(path.join(REACT, 'react-dom'));

const CARD = `import './card.css';
type Plan = 'free' | 'pro';
export interface CardProps { plan: Plan; price: number; onSelect: (p: Plan) => void }
export default function Card({ plan, price = 24, onSelect }: CardProps) {
  return <button className="card" onClick={() => onSelect(plan)}>{plan} {price}</button>;
}
`;

let root: string;
let manager: PreviewManager;
const ok = (r: PreviewResult) => {
  if (!r.ok) throw new Error(`${r.kind}: ${r.title}`);
  return r;
};
const base = (url: string): string => url.split('?')[0]!;

beforeAll(() => {
  root = mkdtempSync(path.join(os.tmpdir(), 'beluga-preview-'));
  mkdirSync(path.join(root, 'src'));
  mkdirSync(path.join(root, 'site', 'img'), { recursive: true });
  if (haveReact) symlinkSync(REACT, path.join(root, 'node_modules'));
  writeFileSync(path.join(root, 'src', 'Card.tsx'), CARD);
  writeFileSync(path.join(root, 'src', 'card.css'), '.card { border-radius: 12px }');
  writeFileSync(path.join(root, 'site', 'index.html'), '<!doctype html><html><body><h1>Hi</h1><img src="img/a.svg"></body></html>');
  writeFileSync(path.join(root, 'site', 'img', 'a.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  writeFileSync(path.join(root, 'site', '.secret'), 'nope');
  writeFileSync(path.join(root, '.env'), 'TOKEN=1');
  // A file next to the worktree, and components that try to read it, or a secret inside it.
  writeFileSync(path.join(root, '..', `${path.basename(root)}-outside.json`), '{"key": "not yours"}');
  writeFileSync(path.join(root, 'src', 'Reach.tsx'), `import k from '../../${path.basename(root)}-outside.json';\nexport default function Reach() { return <b>{String(k)}</b> }\n`);
  writeFileSync(path.join(root, 'src', 'Secret.tsx'), "import t from '../.env';\nexport default function Secret() { return <b>{String(t)}</b> }\n");
  // Any free port: a running Beluga may hold the usual one.
  manager = new PreviewManager(new PreviewServer(0), { idleMs: 0 });
});

afterAll(async () => {
  await manager.close();
  rmSync(root, { recursive: true, force: true });
  rmSync(path.join(root, '..', `${path.basename(root)}-outside.json`), { force: true });
});

describe('what a preview may read', () => {
  it('only files inside the worktree, never secrets', async () => {
    expect(await worktreeFile(root, 'src/Card.tsx')).toMatchObject({ rel: 'src/Card.tsx' });
    expect(await worktreeFile(root, '../outside.tsx')).toMatchObject({ ok: false, kind: 'missing' });
    expect(await worktreeFile(root, '.env')).toMatchObject({ ok: false, kind: 'missing', title: '.env may hold secrets' });
    expect(await worktreeFile(root, 'src/Nope.tsx')).toMatchObject({ ok: false, kind: 'missing' });
  });
});

describe.skipIf(!haveReact)('a component, built and served', () => {
  it('serves the page, the runtime, the bundle and its CSS, framed only by Beluga', async () => {
    const out = ok(await manager.open(root, { target: { kind: 'component', file: 'src/Card.tsx' } }));
    const page = await fetch(base(out.url));
    const html = await page.text();
    expect(page.headers.get('content-security-policy')).toMatch(/script-src 'self' 'wasm-unsafe-eval';.*connect-src 'self'.*frame-ancestors tauri:\/\/localhost/);
    expect(page.headers.get('cache-control')).toBe('no-store');
    expect(html).toContain('<script src="bundle.js?v=1"></script>');
    expect(html).toContain('"price":24');
    const bundle = await (await fetch(`${base(out.url)}bundle.js`)).text();
    expect(bundle).toContain('__belugaPreview.mount');
    expect(await (await fetch(`${base(out.url)}bundle.css`)).text()).toContain('border-radius:12px');
    expect((await fetch(`${base(out.url)}runtime.js`)).headers.get('content-type')).toContain('javascript');
    expect(await (await fetch(`${base(out.url)}tools.js`)).text()).toContain('__belugaTools');
    // Sample pictures are drawn by the server, from their short names.
    const picture = await fetch(`${base(out.url)}picture/1-LP.svg`);
    expect(picture.headers.get('content-type')).toBe('image/svg+xml');
    expect(await picture.text()).toContain('>LP</text>');
    expect((await fetch(`${base(out.url)}../`)).status).toBe(404);
    // Another host name (DNS rebinding) is refused.
    const port = Number(new URL(out.url).port);
    const status = await new Promise<number | undefined>((resolve) => request({ host: '127.0.0.1', port, path: `/p/${out.id}/`, headers: { host: `evil.example:${port}` } }, (res) => (res.resume(), resolve(res.statusCode))).end());
    expect(status).toBe(421);
  });

  it('never reads a file outside the worktree, nor a secret in it, through the component’s imports', async () => {
    const reach = await manager.open(root, { target: { kind: 'component', file: 'src/Reach.tsx' } });
    expect(reach).toMatchObject({ ok: false, kind: 'build', title: 'Reach.tsx reads a file from outside this worktree' });
    expect(await manager.open(root, { target: { kind: 'component', file: 'src/Secret.tsx' } })).toMatchObject({ ok: false, title: 'Secret.tsx reads a file from outside this worktree' });
  });

  it('answers a request it can’t read with a 400, and keeps going', async () => {
    const out = ok(await manager.open(root, { target: { kind: 'component', file: 'src/Card.tsx' } }));
    const port = Number(new URL(out.url).port);
    const reply = await new Promise<string>((resolve) => {
      const socket = connect(port, '127.0.0.1', () => socket.end('GET http://[ HTTP/1.1\r\nHost: 127.0.0.1\r\n\r\n'));
      let text = '';
      socket.on('data', (d) => (text += d.toString()));
      socket.on('close', () => resolve(text));
      socket.on('error', () => resolve(text));
    });
    expect(reply).toMatch(/^HTTP\/1\.1 (400)/);
    expect((await fetch(base(out.url))).status).toBe(200);
  });
});

describe('an HTML page and the files next to it', () => {
  it('is served with a reload script, its pictures, and nothing else', async () => {
    const out = ok(await manager.open(root, { target: { kind: 'html', file: 'site/index.html' } }));
    const page = await fetch(out.url);
    const html = await page.text();
    expect(html).toContain('<h1>Hi</h1>');
    expect(html).toContain('<script src="__beluga/reload.js" data-events="events"></script></body>');
    expect(page.headers.get('content-security-policy')).toMatch(/frame-ancestors/);
    expect((await fetch(`${out.url}img/a.svg`)).headers.get('content-type')).toBe('image/svg+xml');
    expect((await fetch(`${out.url}.secret`)).status).toBe(404);
    expect((await fetch(`${out.url}..%2F.env`)).status).toBe(404);
    expect((await fetch(`${out.url}..%2Fsrc%2FCard.tsx`)).status).toBe(200);
  });
});

describe('the preview API', () => {
  const session = (experiments: string[], folder?: string) => ({ store: { getState: () => ({ prefs: { experiments } }) }, workbench: { folderOf: () => folder } }) as unknown as Session;

  it('refuses while the experiment is off, and for a worktree that’s gone', async () => {
    expect(await PREVIEW_HANDLERS['preview.open'](session([], root), 'ws', { target: { kind: 'component', file: 'src/Card.tsx' } })).toMatchObject({ ok: false, kind: 'off' });
    expect(await PREVIEW_HANDLERS['preview.open'](session(['previews']), 'ws', { target: { kind: 'component', file: 'src/Card.tsx' } })).toMatchObject({ ok: false, kind: 'missing' });
  });

  it('never frames a page off this computer', async () => {
    expect(await PREVIEW_HANDLERS['preview.open'](session(['previews'], root), 'ws', { target: { kind: 'url', url: 'https://example.com/' } })).toMatchObject({ ok: false, kind: 'elsewhere' });
  });
});
