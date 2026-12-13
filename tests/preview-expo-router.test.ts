import { existsSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { expoRouterModule, routeParamsOf, routePathOf } from '../src/preview/expo-router.js';
import { PreviewManager } from '../src/preview/manager.js';
import { PreviewServer } from '../src/preview/server.js';

/** An Expo screen drawn alone: expo-router as a stand-in, its [segments] with sample values. */

describe('expo-router for one screen', () => {
  it('gives the screen’s own [segments] a sample value', () => {
    expect(routeParamsOf('packages/companion/app/dashboard/[id].tsx')).toEqual({ id: 'sample' });
    expect(routeParamsOf('app/(tabs)/[org]/files/[...rest].tsx')).toEqual({ org: 'sample', rest: ['sample'] });
    expect(routeParamsOf('app/(tabs)/people.tsx')).toEqual({});
  });

  it('shows at the address its file names, without groups or index', () => {
    expect(routePathOf('packages/companion/app/(tabs)/people.tsx')).toBe('/people');
    expect(routePathOf('app/chat/[id].tsx')).toBe('/chat/sample');
    expect(routePathOf('app/(tabs)/index.tsx')).toBe('/');
  });

  it('turns router moves into events, never a crash', () => {
    const mod = expoRouterModule('app/chat/[id].tsx');
    expect(mod).toContain(`note('router.push'`);
    expect(mod).toContain('const params = Object.freeze({"id":"sample"});');
    expect(mod).toContain('useFocusEffect');
  });
});

const companion = path.resolve('packages/companion');
const installed = existsSync(path.join(companion, 'node_modules/expo-router')) && existsSync(path.join(companion, 'node_modules/react-native-web'));

describe.skipIf(!installed)('a companion screen, built end to end', () => {
  it('builds with its safe area and the router stand-in', async () => {
    const manager = new PreviewManager(new PreviewServer(0), { idleMs: 0 });
    try {
      const r = await manager.open(process.cwd(), { target: { kind: 'component', file: 'packages/companion/app/dashboard/[id].tsx' } });
      if (!r.ok) throw new Error(`${r.kind}: ${r.title} ${r.forClaude ?? ''}`);
    } finally {
      await manager.close();
    }
  }, 120_000);
});
