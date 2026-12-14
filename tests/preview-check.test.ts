import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { type CheckDeps, checkPreview } from '../src/preview/check.js';
import type { PreviewResult } from '../src/shared/preview/opened.js';
import { previewAddress } from '../packages/mac/src/components/preview/draw-check.js';
import { runToolSuites } from '../src/agent/run-tools.js';
import { ViewShelf } from '../src/agent/view-tools.js';
import { CAPS, COMPUTER_CAPS } from '../src/ipc/protocol.js';
import { ClientRegistry } from '../src/daemon/clients.js';
import { DESKTOP, isSmall, pageLike, parsePreviewRef, stillName } from '../src/shared/preview/ref.js';
import { findWorkspace } from '../src/shared/preview/where.js';
import { fitOf } from '../packages/mac/src/components/preview/preview-model.js';
import type { AgentRunInput, RoomBridge } from '../src/agent/types.js';

/**
 * Your agent checks a preview before it shows it (BLG-1269): built here, drawn off screen in the
 * Mac window, and told whether it draws, why not, and where its picture is.
 */

const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-check-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

/** A 1×1 PNG. */
const PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNkYAAAAAYAAjCB0C8AAAAASUVORK5CYII=';
const built: PreviewResult = { ok: true, id: 'a'.repeat(32), url: `http://127.0.0.1:47791/p/${'a'.repeat(32)}/?v=1`, kind: 'component', version: 1, props: { title: 'Hi' }, component: { name: 'Card', exports: ['Card'], props: [], framework: 'react' } };
const deps = (over: Partial<CheckDeps> = {}): CheckDeps => ({ open: async () => built, pictures: dir, ...over });

describe('checking a preview before showing it', () => {
  it('says plainly when the block doesn’t read', async () => {
    expect(await checkPreview('not a file', deps())).toMatchObject({ ok: false, text: expect.stringContaining('first line must be') });
  });

  it('passes on why it can’t build, with the details, and the way out', async () => {
    const out = await checkPreview('src/Card.tsx', deps({ open: async () => ({ ok: false, kind: 'missing-import', title: 'Card.tsx imports a file that isn’t there', detail: 'x', forClaude: 'could not find ./Nope' }) }));
    expect(out.ok).toBe(false);
    expect(out.text).toContain('could not find ./Nope');
    expect(out.text).toContain('show a screenshot instead');
  });

  it('draws it with the props it was built with, and keeps its picture to look at', async () => {
    let asked: unknown;
    const out = await checkPreview('```beluga-preview\nsrc/Card.tsx\nprops: {"title": "Hi"}\n```', deps({ draw: async (f) => ((asked = f), { drawn: true, height: 180, png: PNG }) }));
    expect(asked).toEqual({ url: built.ok ? built.url : '', props: { title: 'Hi' } });
    expect(out.ok).toBe(true);
    expect(out.text).toContain('It draws (180 px tall)');
    const picture = path.join(dir, 'src_Card.tsx.png');
    expect(out.text).toContain(picture);
    expect(readFileSync(picture).subarray(1, 4).toString()).toBe('PNG');
  });

  it('says why it stopped while drawing, in the words the chat would use', async () => {
    const out = await checkPreview('src/Card.tsx', deps({ draw: async () => ({ drawn: false, error: { message: 'useProject outside ProjectProvider' } }) }));
    expect(out.ok).toBe(false);
    expect(out.text).toContain('Card needs to sit inside ProjectProvider');
  });

  it('tells an empty drawing and one that never drew from one that works', async () => {
    expect(await checkPreview('src/Card.tsx', deps({ draw: async () => ({ drawn: true, height: 40 }) }))).toMatchObject({ ok: false, text: expect.stringContaining('nothing visible') });
    expect(await checkPreview('src/Card.tsx', deps({ draw: async () => ({ drawn: false, timedOut: true }) }))).toMatchObject({ ok: false, text: expect.stringContaining('never drew in time') });
  });

  it('with no window to draw it, says it builds and that the rest isn’t known', async () => {
    expect((await checkPreview('src/Card.tsx', deps())).text).toContain('No Beluga window is open');
    expect((await checkPreview('src/Card.tsx', deps({ draw: () => Promise.reject(new Error('No screen can drawPreview right now')) }))).text).toContain('no Beluga window could draw it');
  });
});

describe('who may draw one', () => {
  it('the window draws only previews of this computer’s preview server', () => {
    expect(previewAddress(`http://127.0.0.1:47791/p/${'b'.repeat(32)}/`)).toBeDefined();
    for (const bad of ['https://example.com/p/x/', `http://127.0.0.1:47791/other/`, 'file:///etc/hosts', `http://evil.test/p/${'b'.repeat(32)}/`, 42]) expect(previewAddress(bad)).toBeUndefined();
  });

  it('only this Mac’s own daemon asks: one of your other computers can’t', () => {
    expect(CAPS).toContain('drawPreview');
    expect(COMPUTER_CAPS).not.toContain('drawPreview');
  });

  it('only the Mac app draws one, never a browser that was used more lately', () => {
    const clients = new ClientRegistry();
    const mac = clients.add({ kind: 'mac', version: '1', caps: ['drawPreview', 'notify'], send: () => undefined });
    clients.add({ kind: 'web', version: '1', caps: ['drawPreview', 'notify'], send: () => undefined });
    expect(clients.pickKind('drawPreview', 'mac')?.id).toBe(mac.id);
    expect(new ClientRegistry().pickKind('drawPreview', 'mac')).toBeUndefined();
  });

  it('runs get the tool only with Live previews on (their input carries it)', () => {
    const bridge = {} as RoomBridge;
    const base = { prompt: '', channel: 'c', from: 'me' } as unknown as AgentRunInput;
    expect(Object.keys(runToolSuites(base, bridge, new ViewShelf(), dir))).not.toContain('beluga_preview');
    expect(Object.keys(runToolSuites({ ...base, previewTools: { check: async () => ({ ok: true, text: '' }) } }, bridge, new ViewShelf(), dir))).toContain('beluga_preview');
  });
});

describe('picture or live, and how it sits', () => {
  it('a part with nothing to use is shown as its picture (a line to paste); one with controls, live', async () => {
    const still = await checkPreview('src/Card.tsx', deps({ draw: async () => ({ drawn: true, height: 120, png: PNG, controls: 0 }) }));
    expect(still.text).toContain('show its picture instead of the block');
    expect(still.text).toContain(`![Card](${path.join(dir, 'src_Card.tsx.png')})`);
    const used = await checkPreview('src/Card.tsx', deps({ draw: async () => ({ drawn: true, height: 120, png: PNG, controls: 3 }) }));
    expect(used.text).toContain('It has 3 things to use');
    expect(used.text).toContain('show the block, so it’s live');
  });

  it('with nowhere to keep its picture, it never offers an empty picture line', async () => {
    const out = await checkPreview('src/Card.tsx', { open: async () => built, draw: async () => ({ drawn: true, height: 120, png: PNG, controls: 0 }) });
    expect(out.text).toContain('its picture couldn’t be kept: show the block');
    expect(out.text).not.toContain('![');
  });

  it('a Retina picture gets an @2x copy for the answer, shown at its own size', async () => {
    const out = await checkPreview('src/Card.tsx', deps({ draw: async () => ({ drawn: true, height: 120, png: PNG, controls: 0, scale: 2 }) }));
    const copy = path.join(dir, 'src_Card.tsx@2x.png');
    expect(out.text).toContain(`![Card](${copy})`);
    expect(readFileSync(copy).subarray(1, 4).toString()).toBe('PNG');
  });

  it('keeps its picture where the chat’s picture of the block looks', async () => {
    await checkPreview('src/Card.tsx\nscene:\nexport default function S() { return null; }', deps({ draw: async () => ({ drawn: true, height: 120, png: PNG }) }));
    expect(readFileSync(path.join(dir, stillName({ kind: 'component', file: 'src/Card.tsx' }, 'export default function S() { return null; }'))).subarray(1, 4).toString()).toBe('PNG');
  });

  it('a page is drawn at a desktop’s width', async () => {
    let asked: { width?: number } = {};
    await checkPreview('app/dashboard/page.tsx', deps({ draw: async (f) => ((asked = f), { drawn: true, height: 900 }) }));
    expect(asked.width).toBe(DESKTOP);
  });

  it('small parts centred, pages and overflowing layouts wide, the rest as wide as the chat', () => {
    expect(fitOf({ width: 120, height: 40 }, 700, false)).toEqual({ fit: 'center' });
    expect(fitOf({ width: 420, height: 400 }, 700, false)).toEqual({ fit: 'fit' });
    expect(fitOf({ width: 700, height: 200, scrollWidth: 1180 }, 700, false)).toEqual({ fit: 'wide', width: 1180 });
    expect(fitOf({ width: 100, height: 40 }, 700, true)).toEqual({ fit: 'wide', width: DESKTOP });
    expect(pageLike('app/(app)/admin/page.tsx', 'AdminPage')).toBe(true);
    expect(pageLike('src/components/Badge.tsx', 'Badge')).toBe(false);
    expect(isSmall(200, 300, 700)).toBe(false);
  });

  it('a scene’s picture is its own', () => {
    const file = { kind: 'component' as const, file: 'src/Card.tsx' };
    expect(stillName(file)).toBe('src_Card.tsx.png');
    expect(stillName(file, 'a')).not.toBe(stillName(file, 'b'));
    expect(stillName(file, 'a')).toMatch(/^src_Card\.tsx\.scene-[0-9a-f]{8}\.png$/);
  });
});

describe('a chat that works in worktrees through threads', () => {
  const projects = [
    { id: 'chats', name: 'Chats', root: '', workspaces: [{ id: 'chat-1', name: 'plan the launch', path: '/c/chat-1', kind: 'chat' }] },
    { id: 'p1', name: 'landing', root: '/p/landing', workspaces: [
      { id: 'main-1', name: 'landing', path: '/p/landing', kind: 'main' },
      { id: 'wt-old', name: 'new-hero', path: '/w/old', kind: 'worktree', archived: true },
      { id: 'wt-9', name: 'new-hero', path: '/w/new-hero', kind: 'worktree', branch: 'beluga/new-hero' },
    ] },
  ];

  it('names a worktree by its thread id, its name, its branch, or a project by its name', () => {
    expect(findWorkspace(projects, 'wt-9')?.path).toBe('/w/new-hero');
    expect(findWorkspace(projects, 'New-Hero')?.id).toBe('wt-9');
    expect(findWorkspace(projects, 'beluga/new-hero')?.id).toBe('wt-9');
    expect(findWorkspace(projects, 'landing')?.id).toBe('main-1');
    expect(findWorkspace(projects, 'nowhere')).toBeUndefined();
  });

  it('a block says which worktree it is of', () => {
    expect(parsePreviewRef('src/components/Hero.tsx\nin: wt-9')?.in).toBe('wt-9');
    expect(parsePreviewRef('src/components/Hero.tsx\nin: ../../etc')?.in).toBe('../../etc');
    expect(parsePreviewRef('http://localhost:3000/\nin: wt-9')?.in).toBeUndefined();
  });

  it('the check builds in that worktree and keeps its picture there', async () => {
    let builtIn: string | undefined;
    let picturesOf: string | undefined;
    const out = await checkPreview('src/Card.tsx\nin: wt-9', {
      open: async (_spec, within) => ((builtIn = within), built),
      picturesIn: async (within) => ((picturesOf = within), dir),
      draw: async () => ({ drawn: true, height: 120, png: PNG, controls: 0 }),
    });
    expect(builtIn).toBe('wt-9');
    expect(picturesOf).toBe('wt-9');
    expect(out.text).toContain('![Card](');
  });
});
