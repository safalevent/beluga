import { describe, expect, it } from 'vitest';
import { openCommand, revealCommand, spawnOptions } from '../src/core/os-open.js';

describe('opening things with the system', () => {
  it('gives Explorer back slashes only: a "/" is a switch to it', () => {
    expect(openCommand('C:\\Users\\me\\.beluga/logs', 'win32').args).toEqual(['C:\\Users\\me\\.beluga\\logs']);
    expect(openCommand('C:\\proj/.beluga/scratch/shot.png', 'win32').args).toEqual(['C:\\proj\\.beluga\\scratch\\shot.png']);
    expect(openCommand('C:/proj', 'win32').args).toEqual(['C:\\proj']);
  });

  it('never starts Explorer with its window hidden: windowsHide would keep the folder window invisible', () => {
    expect(spawnOptions(openCommand('C:\\proj', 'win32'))).toEqual({ stdio: 'ignore', detached: true, windowsHide: false });
    expect(spawnOptions(revealCommand('C:\\proj\\a.png', 'win32'))).toEqual({ stdio: 'ignore', detached: true, windowsHide: false, windowsVerbatimArguments: true });
    expect(spawnOptions(openCommand('/Users/me/proj', 'darwin')).windowsHide).toBe(false);
  });
});
