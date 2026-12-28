import { describe, expect, it } from 'vitest';
import type { View } from '../src/core/store.js';
import { DEFAULT_LAYOUT, normalizeLayout, migratePrefs } from '../packages/mac/src/lib/panel-model.js';

const ws: View = { kind: 'workspace', id: 'w1', tab: 'chat' };

describe('the right panel’s dock', () => {
  it('a saved start layout is made whole: every tab once, nothing unknown', () => {
    expect(normalizeLayout(undefined)).toEqual(DEFAULT_LAYOUT);
    expect(normalizeLayout({ top: ['terminal', 'nope', 'terminal'], bottom: ['terminal', 'files'] })).toEqual({ top: ['plan', 'terminal', 'sources', 'scratch', 'changes', 'info', 'phone'], bottom: ['files', 'desktop', 'background', 'docker'] });
  });
});

describe('preferences from earlier versions', () => {
  it('a terminal docked beside the chat becomes the panel’s Terminal tab', () => {
    expect(migratePrefs({ dock: 'right', dockSize: 0.5, sidebar: true })).toEqual({ termIn: 'panel', drawerSize: 0.5, sidebar: true });
  });

  it('the tab each of the two panes remembered is what its place shows in the dock', () => {
    const before = { panelTabs: { 'ws:a': 'files', 'ws:a|bottom': 'background', app: 'info', 'ws:b|bottom': 'nope' }, sidebar: true };
    expect(migratePrefs(before)).toEqual({ sidebar: true, panelShown: { 'ws:a': ['files', 'background'], app: ['info'] } });
    // Already brought over: what's remembered now stays.
    expect(migratePrefs({ panelTabs: { app: 'info' }, panelShown: { app: ['files'] } })).toEqual({ panelShown: { app: ['files'] } });
  });
});
