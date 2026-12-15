import { cpSync, rmSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseConfig } from '../src/config.js';
import { clearDaemonInfo, releaseLock } from '../src/daemon/files.js';
import { type RunningDaemon, startDaemon } from '../src/daemon/main.js';
import { isPublicFile, webConfigPath } from '../src/daemon/web-access.js';
import { webSessionsPath } from '../src/daemon/web-sessions.js';
import { builtUi, get } from './web-helpers.js';

const MAC = path.resolve(import.meta.dirname, '../packages/mac');

describe('the installable web app', () => {
  it('only the manifest and icons are public', () => {
    expect(isPublicFile('/manifest.webmanifest')).toBe(true);
    expect(isPublicFile('/icons/icon-192.png')).toBe(true);
    expect(isPublicFile('/icons/../daemon.json')).toBe(false);
    expect(isPublicFile('/icons/x.js')).toBe(false);
    expect(isPublicFile('/index.html')).toBe(false);
    expect(isPublicFile('/')).toBe(false);
  });
});

describe('the web port and installing', () => {
  const daemons: RunningDaemon[] = [];
  afterEach(async () => {
    for (const d of daemons.splice(0)) await d.stop();
    clearDaemonInfo();
    releaseLock();
    rmSync(webSessionsPath(), { force: true });
    rmSync(webConfigPath(), { force: true });
  });

  it('serves the manifest and icons to a browser not let in yet, and nothing else', async () => {
    const root = builtUi();
    cpSync(path.join(MAC, 'public'), root, { recursive: true });
    const d = await startDaemon(parseConfig(['--no-agent', '--tunnel', 'none', '--name', 'kay']), { version: '1.0.0', keepAlive: true, web: { port: 0, root } });
    daemons.push(d);
    const port = Number(new URL(d.webUrl!).port);
    const m = await get(port, '/manifest.webmanifest');
    expect(m.status).toBe(200);
    expect(m.headers['content-type']).toContain('application/manifest+json');
    expect(JSON.parse(m.body.toString())).toMatchObject({ name: 'Beluga' });
    const icon = await get(port, '/icons/icon-192.png');
    expect(icon.status).toBe(200);
    expect(icon.headers['content-type']).toBe('image/png');
    expect((await get(port, '/', {})).status).toBe(401);
    expect((await get(port, '/assets/index-Ab12Cd34.js')).status).toBe(401);
    expect((await get(port, '/manifest.webmanifest', {}, 'POST')).status).toBe(401);
  });
});
