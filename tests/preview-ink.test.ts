import { existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { request } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { reactDomFits } from '../src/preview/ink.js';
import { PreviewManager } from '../src/preview/manager.js';
import { PreviewServer } from '../src/preview/server.js';
import type { PreviewResult } from '../src/shared/preview/opened.js';

/** A terminal UI (Ink) drawn in a page: plain elements for Ink, Beluga's react-dom when the project has none. */

describe('react-dom from Beluga', () => {
  it('stands in only for the same React major and minor', () => {
    expect(reactDomFits('19.3.1', '19.3.0')).toBe(true);
    expect(reactDomFits('19.2.0', '19.3.1')).toBe(false);
    expect(reactDomFits('18.3.1', '19.3.1')).toBe(false);
    expect(reactDomFits(undefined, '19.3.1')).toBe(false);
  });
});

const REACT = path.resolve('node_modules/react');
const haveReact = existsSync(REACT) && existsSync(path.resolve('node_modules/react-dom'));

describe.skipIf(!haveReact)('an Ink component', () => {
  let root: string;
  let manager: PreviewManager;
  const get = (url: string): Promise<string> =>
    new Promise((resolve, reject) => {
      const req = request(url, (res) => {
        let body = '';
        res.on('data', (c) => (body += c));
        res.on('end', () => resolve(body));
      });
      req.on('error', reject);
      req.end();
    });

  beforeAll(() => {
    root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-ink-')));
    // A CLI project: React and Ink, no react-dom.
    mkdirSync(path.join(root, 'node_modules'), { recursive: true });
    symlinkSync(REACT, path.join(root, 'node_modules', 'react'));
    writeFileSync(path.join(root, 'package.json'), JSON.stringify({ name: 'cli', dependencies: { ink: '^8.0.0', react: '^19.3.0' } }));
    mkdirSync(path.join(root, 'src'), { recursive: true });
    writeFileSync(
      path.join(root, 'src', 'Status.tsx'),
      `import { Box, Text, useInput, useApp } from 'ink';
export default function Status({ name = 'build' }: { name?: string }) {
  useInput(() => undefined);
  useApp();
  return <Box borderStyle="round" borderColor="cyan" paddingX={1} flexDirection="column"><Text bold color="green">{name}</Text><Text dimColor>ready</Text></Box>;
}
`,
    );
    manager = new PreviewManager(new PreviewServer(0), { idleMs: 0 });
  });
  afterAll(async () => {
    await manager.close();
    rmSync(root, { recursive: true, force: true });
  });

  it('draws as plain elements in a terminal frame', async () => {
    const r: PreviewResult = await manager.open(root, { target: { kind: 'component', file: 'src/Status.tsx' } });
    if (!r.ok) throw new Error(`${r.kind}: ${r.title} ${r.forClaude ?? ''}`);
    const js = await get(`${r.url.split('?')[0]}bundle.js`);
    expect(js).toContain('beluga-ink-frame');
    expect(js).not.toContain('react-devtools-core');
  });
});
