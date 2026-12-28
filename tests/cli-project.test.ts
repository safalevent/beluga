
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { cloneName, findProject, isGitUrl } from '../src/cli/project.js';
import { clearDaemonInfo, releaseLock } from '../src/daemon/files.js';
import { type RunningDaemon } from '../src/daemon/main.js';
import type { SocketClient } from '../src/ipc/socket-client.js';

const running: RunningDaemon[] = [];
const clients: SocketClient[] = [];
afterEach(async () => {
  for (const c of clients.splice(0)) c.close();
  for (const d of running.splice(0)) await d.stop();
  clearDaemonInfo();
  releaseLock();
});

describe('reading what was given', () => {
  it('tells git URLs from folders, and names the clone', () => {
    for (const url of ['https://github.com/kayraucklnc/beluga', 'git@github.com:kayraucklnc/beluga.git', 'ssh://git@host/x/y.git', 'file:///srv/git/x.git']) expect(isGitUrl(url)).toBe(true);
    for (const dir of ['~/code/x', './x', '/srv/x', 'x']) expect(isGitUrl(dir)).toBe(false);
    expect(cloneName('https://github.com/kayraucklnc/beluga.git')).toBe('beluga');
    expect(cloneName('git@github.com:kayraucklnc/site')).toBe('site');
    expect(cloneName('https://github.com/a/b/')).toBe('b');
    // A Windows folder in a file:// URL (BLG-728).
    expect(cloneName('file://C:\\Users\\me\\tool.git')).toBe('tool');
  });

  it('finds a project by name, id or folder', () => {
    // Roots as this system writes them (`D:\d\web` on Windows).
    const p = (id: string, name: string, root: string) => ({ id, name, root: path.resolve(root), base: 'main', workspaces: [] });
    const list = [p('1', 'api', '/c/api'), p('2', 'web', '/c/web'), p('3', 'web', '/d/web')];
    expect(findProject(list, 'API')).toMatchObject({ id: '1' });
    expect(findProject(list, path.resolve('/d/web'))).toMatchObject({ id: '3' });
    expect(findProject(list, 'web', '/c')).toMatchObject({ id: '2' });
    expect(findProject(list, 'web', '/elsewhere')).toMatch(/2 projects are called/);
    expect(findProject(list, 'x', '/elsewhere')).toMatch(/No project is called “x”/);
  });
});
