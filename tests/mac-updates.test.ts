import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { INITIAL_UPDATE_STATE, type UpdateState } from '../packages/mac/src/lib/update-model.js';

/**
 * The Mac app's own updates, as the window shows them (packages/mac/src/lib/update-model.ts).
 * When to look and when to install quietly is decided in the app shell and tested there
 * (packages/mac/src-tauri/src/update_rules.rs).
 */

const state = (patch: Partial<UpdateState> = {}): UpdateState => ({ ...INITIAL_UPDATE_STATE, current: '0.4.0', ...patch });
const ready = state({ phase: 'ready', available: { version: '0.5.0', notes: '- Faster' }, choice: 'quit' });

describe('the Mac app version', () => {
  it('is the same in tauri.conf.json and package.json, so a release is detected as newer', () => {
    const conf = JSON.parse(readFileSync('packages/mac/src-tauri/tauri.conf.json', 'utf8')) as { version: string; plugins: { updater: { endpoints: string[]; pubkey: string } }; bundle: { createUpdaterArtifacts: boolean } };
    const pkg = JSON.parse(readFileSync('packages/mac/package.json', 'utf8')) as { version: string };
    expect(conf.version).toBe(pkg.version);
    expect(conf.bundle.createUpdaterArtifacts).toBe(true);
    expect(conf.plugins.updater.endpoints).toEqual(['https://github.com/beluga-labs/beluga/releases/latest/download/latest.json']);
    expect(Buffer.from(conf.plugins.updater.pubkey, 'base64').toString()).toContain('minisign public key');
  });
});
