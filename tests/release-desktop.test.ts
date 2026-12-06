import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const root = path.resolve(import.meta.dirname, '..');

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
  it('names platforms as the updater does and picks what it installs', async () => {
    const { platformKey, pickBuilt, assetName } = await desktop();
    expect(platformKey('linux', 'x64')).toBe('linux-x86_64');
    expect(platformKey('win32', 'arm64')).toBe('windows-aarch64');
    const linux = pickBuilt('linux', ['b/deb/Beluga_1.9.0_amd64.deb', 'b/appimage/Beluga_1.9.0_amd64.AppImage', 'b/appimage/Beluga_1.9.0_amd64.AppImage.sig', 'b/rpm/Beluga-1.9.0-1.x86_64.rpm']);
    expect(linux.update).toBe('b/appimage/Beluga_1.9.0_amd64.AppImage');
    expect(linux.offered).toHaveLength(3);
    expect(pickBuilt('win32', ['b/nsis/Beluga_1.9.0_x64-setup.exe', 'b/nsis/Beluga_1.9.0_x64-setup.exe.sig']).update).toBe('b/nsis/Beluga_1.9.0_x64-setup.exe');
    expect(assetName('Klaud_1.9.0_x64-setup.exe', 'Klaud')).toBe('Beluga_1.9.0_x64-setup.exe');
  });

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

  it('signs the Windows build when a signing account is set, and says so when it is half set up (#711)', async () => {
    const { windowsSignConfig } = await desktop();
    expect(windowsSignConfig({})).toBeUndefined();
    expect(windowsSignConfig({ WINDOWS_SIGN_ENDPOINT: '', WINDOWS_SIGN_ACCOUNT: '', WINDOWS_SIGN_PROFILE: '' })).toBeUndefined();
    const sign = windowsSignConfig({ WINDOWS_SIGN_ENDPOINT: 'https://wus2.codesigning.azure.net', WINDOWS_SIGN_ACCOUNT: 'beluga', WINDOWS_SIGN_PROFILE: 'release' })?.bundle.windows.signCommand;
    expect(sign?.cmd).toBe('artifact-signing-cli');
    expect(sign?.args).toEqual(['-e', 'https://wus2.codesigning.azure.net', '-a', 'beluga', '-c', 'release', '-d', 'Beluga', '%1']);
    expect(() => windowsSignConfig({ WINDOWS_SIGN_ACCOUNT: 'beluga' })).toThrow(/WINDOWS_SIGN_ENDPOINT, WINDOWS_SIGN_PROFILE/);
  });

  it('the release workflow signs the Windows build and checks it, and the exe gets a valid checksum (#711)', () => {
    const workflow = readFileSync(path.join(root, '.github/workflows/release-desktop.yml'), 'utf8');
    expect(workflow).toContain('release-desktop.mjs sign-config');
    expect(workflow).toContain('cargo install artifact-signing-cli --version 0.12.0 --locked');
    expect(workflow).toContain('Get-AuthenticodeSignature');
    expect(readFileSync(path.join(root, 'packages/mac/src-tauri/build.rs'), 'utf8')).toContain('cargo:rustc-link-arg-bins=/RELEASE');
  });

  it('pins the same signing tool version in the script and the workflow', async () => {
    const mod = (await import('../scripts/release-desktop.mjs' as string)) as { ARTIFACT_SIGNING_CLI: { name: string; version: string } };
    const workflow = readFileSync(path.join(root, '.github/workflows/release-desktop.yml'), 'utf8');
    expect(workflow).toContain(`cargo install ${mod.ARTIFACT_SIGNING_CLI.name} --version ${mod.ARTIFACT_SIGNING_CLI.version}`);
  });
});
