import { describe, expect, it } from 'vitest';
import type { View } from '../src/core/store.js';
import { DRAWER_MAX, PANEL_MIN, REMEMBERED_LAYOUTS, clampPanelWidth, clampShare, DEFAULT_LAYOUT, normalizeLayout, migratePrefs, panelTabsFor, rememberLayout, slotsFor, startGroups, usableLayout } from '../packages/mac/src/lib/panel-model.js';
import { foundRows } from '../packages/mac/src/layout/panel/tree.js';

const ws: View = { kind: 'workspace', id: 'w1', tab: 'chat' };

describe('the right panel’s dock', () => {
  it('the two panes you had before the dock are how it starts', () => {
    const yours = normalizeLayout({ top: ['files', 'terminal'], bottom: ['info', 'changes'] });
    expect(startGroups(slotsFor(panelTabsFor(ws, 'worktree')), yours)).toEqual({ top: ['files', 'terminal', 'scratch'], bottom: ['info', 'changes', 'background'] });
  });

  it('a saved start layout is made whole: every tab once, nothing unknown', () => {
    expect(normalizeLayout(undefined)).toEqual(DEFAULT_LAYOUT);
    expect(normalizeLayout({ top: ['terminal', 'nope', 'terminal'], bottom: ['terminal', 'files'] })).toEqual({ top: ['plan', 'terminal', 'sources', 'scratch', 'changes', 'info', 'phone'], bottom: ['files', 'desktop', 'background', 'docker'] });
  });

  it('keeps an arrangement per set of tabs, the oldest forgotten, and only ones Dockview can read', () => {
    const layout = { grid: { root: { type: 'branch', data: [] }, width: 384, height: 800, orientation: 'VERTICAL' }, panels: { changes: { id: 'changes' }, terminal: { id: 'terminal' } } };
    expect(usableLayout(layout)).toBe(true);
    expect(usableLayout(undefined)).toBe(false);
    expect(usableLayout({ top: ['changes'], bottom: [] })).toBe(false);
    expect(usableLayout({ ...layout, panels: {} })).toBe(false);
    expect(usableLayout({ ...layout, panels: { nope: { id: 'nope' } } })).toBe(false);
    let map: Record<string, unknown> = {};
    for (let i = 0; i < REMEMBERED_LAYOUTS + 3; i++) map = rememberLayout(map, `k${i}`, layout);
    expect(Object.keys(map)).toHaveLength(REMEMBERED_LAYOUTS);
    expect(map).not.toHaveProperty('k0');
    expect(Object.keys(rememberLayout(map, 'k5', layout)).pop()).toBe('k5');
  });
});

describe('the right panel’s tabs', () => {
  it('is never narrower than the minimum nor wider than 60% of the window, and leaves the center its room', () => {
    expect(clampPanelWidth(100, 1440)).toBe(PANEL_MIN);
    // A wide window: 60% of it.
    expect(clampPanelWidth(4000, 2560)).toBe(1536);
    // Narrower: the center keeps its 480 (CENTER_MIN) first, beside the sidebar too.
    expect(clampPanelWidth(2000, 1440)).toBe(864);
    expect(clampPanelWidth(2000, 1440, 240)).toBe(720);
    expect(clampPanelWidth(2000, 1280, 248)).toBe(552);
    expect(clampPanelWidth(400, 1440)).toBe(400);
    // A tiny window still gets the minimum.
    expect(clampPanelWidth(400, 400)).toBe(PANEL_MIN);
    expect(clampShare(Number.NaN, 0.2, 0.7)).toBe(0.2);
  });
});

describe('preferences from earlier versions', () => {
  it('a terminal docked beside the chat becomes the panel’s Terminal tab', () => {
    expect(migratePrefs({ dock: 'right', dockSize: 0.5, sidebar: true })).toEqual({ termIn: 'panel', drawerSize: 0.5, sidebar: true });
  });

  it('one docked under the chat becomes the open drawer at the same height', () => {
    expect(migratePrefs({ dock: 'bottom', dockSize: 0.9 })).toEqual({ termIn: 'drawer', drawer: true, drawerSize: DRAWER_MAX });
  });

  it('a closed dock keeps the defaults, and new preferences are left alone', () => {
    expect(migratePrefs({ dock: 'off', dockSize: 0.42 })).toEqual({ drawerSize: 0.42 });
    const current = { termIn: 'drawer', drawer: false };
    expect(migratePrefs(current)).toBe(current);
  });

  it('the tab each of the two panes remembered is what its place shows in the dock', () => {
    const before = { panelTabs: { 'ws:a': 'files', 'ws:a|bottom': 'background', app: 'info', 'ws:b|bottom': 'nope' }, sidebar: true };
    expect(migratePrefs(before)).toEqual({ sidebar: true, panelShown: { 'ws:a': ['files', 'background'], app: ['info'] } });
    // Already brought over: what's remembered now stays.
    expect(migratePrefs({ panelTabs: { app: 'info' }, panelShown: { app: ['files'] } })).toEqual({ panelShown: { app: ['files'] } });
  });
});

describe('the Files tab’s tree', () => {
  it('lays the files a name search found out as a tree, folders first, with the match marked in the name', () => {
    const rows = foundRows([
      { path: 'src/server.ts', ranges: [[4, 7]] },
      { path: 'README.md', ranges: [[0, 3]] },
      { path: 'src/lib/auth.ts', ranges: [[0, 3]] },
    ]);
    expect(rows.map((r) => `${'  '.repeat(r.depth)}${r.name}`)).toEqual(['src', '  lib', '    auth.ts', '  server.ts', 'README.md']);
    expect(rows.every((r) => !r.dir || r.open)).toBe(true);
    expect(rows.find((r) => r.name === 'server.ts')?.marks).toEqual([[0, 3]]);
    // A match only in the folders above: nothing to mark in the name.
    expect(rows.find((r) => r.name === 'auth.ts')?.marks).toEqual([]);
  });
});
