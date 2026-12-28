import { describe, expect, it } from 'vitest';

// Plain .mjs scripts (no types): what the tests use of them.
interface Desktop {
  platformKey(os: string, arch: string): string;
  assetName(file: string, productName: string): string;
  pickBuilt(os: string, files: string[]): { offered: string[]; update?: string };
  platformsOf(entries: Array<{ key: string; signature: string; url: string }>): Record<string, { signature: string; url: string }>;
  updateTargets(key: string, file: string): string[];
  windowsSignConfig(env: Record<string, string | undefined>): { bundle: { windows: { signCommand: { cmd: string; args: string[] } } } } | undefined;
}
interface Mac {
  mergeLatest(existing: unknown, next: { version: string; platforms: Record<string, unknown> }): { version: string; platforms: Record<string, unknown> };
}
const desktop = (): Promise<Desktop> => import('../scripts/release-desktop.mjs' as string) as Promise<Desktop>;
const mac = (): Promise<Mac> => import('../scripts/release-mac.mjs' as string) as Promise<Mac>;

describe('Linux and Windows releases (BLG-528)', () => {
  it("adds each platform to the release's latest.json and keeps the Mac's of the same version", async () => {
    const { mergeLatest } = await mac();
    const { platformsOf } = await desktop();
    const macs = { version: '1.9.0', notes: '- Faster', platforms: { 'darwin-aarch64': { signature: 'm', url: 'u-mac' } } };
    const merged = mergeLatest(macs, { version: '1.9.0', platforms: platformsOf([{ key: 'linux-x86_64', signature: 'l', url: 'u-linux' }]) });
    expect(Object.keys(merged.platforms).sort()).toEqual(['darwin-aarch64', 'linux-x86_64']);
    // An older version's entries would offer an older build: they go.
    expect(Object.keys(mergeLatest({ ...macs, version: '1.8.0' }, { version: '1.9.0', platforms: { 'windows-x86_64': {} } }).platforms)).toEqual(['windows-x86_64']);
    expect(mergeLatest(undefined, { version: '1.9.0', platforms: { a: 1 } }).platforms).toEqual({ a: 1 });
  });

  it('gives every signed package the updater name its installs look for', async () => {
    const { updateTargets } = await desktop();
    expect(updateTargets('linux-x86_64', 'b/appimage/Beluga_1.9.0_amd64.AppImage')).toEqual(['linux-x86_64', 'linux-x86_64-appimage']);
    expect(updateTargets('linux-x86_64', 'b/deb/Beluga_1.9.0_amd64.deb')).toEqual(['linux-x86_64-deb']);
    expect(updateTargets('linux-x86_64', 'b/rpm/Beluga-1.9.0-1.x86_64.rpm')).toEqual(['linux-x86_64-rpm']);
    expect(updateTargets('windows-x86_64', 'b/nsis/Beluga_1.9.0_x64-setup.exe')).toEqual(['windows-x86_64', 'windows-x86_64-nsis']);
  });
});
