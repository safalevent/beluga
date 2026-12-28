import { rmSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { pretendSystem } from '../../src/core/gateway/demo-system.js';
import { deviceInfo, parseOsRelease } from '../../src/core/gateway/device.js';

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe('a friend’s screenshot and device info on Linux', () => {
  it('reads the distribution, model, battery and launcher apps', async () => {
    const info = await deviceInfo(pretendSystem({ platform: 'linux' }));
    expect(info).toMatchObject({ os: 'Ubuntu 24.04.1 LTS', model: 'ThinkPad X1 Carbon Gen 12', battery: { percent: 71, charging: true, power: 'AC Power' }, where: 'linux' });
    expect(info.apps).toEqual(['code', 'firefox', 'gnome.Nautilus']);
    expect(parseOsRelease('ID=arch\nPRETTY_NAME=Arch Linux\n')).toBe('Arch Linux');
  });
});

describe('a friend’s screenshot and device info on Windows', () => {
  it('reads the version, model, disk, battery and Start menu apps (never a serial number)', async () => {
    const info = await deviceInfo(pretendSystem({ platform: 'win32' }));
    expect(info).toMatchObject({ os: 'Microsoft Windows 11 Pro (build 26100)', model: 'Dell Inc. XPS 13 9340', disk: { totalGB: 512, freeGB: 200 }, battery: { percent: 64, charging: false, power: 'Battery Power', remaining: '4:10' }, where: 'windows' });
    expect(info.apps).toEqual(['Beluga', 'Visual Studio Code']);
  });
});
