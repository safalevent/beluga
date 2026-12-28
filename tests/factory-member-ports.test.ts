import { describe, expect, it } from 'vitest';
import { memberServers } from '../src/factory/member-ports-rule.js';
import type { Listener, ProcFacts } from '../src/workspaces/ports.js';
import { useFactoryNet } from './factory-net.js';

/** A member's dev servers on a factory, at localhost on their own computer (BLG-1702). */

const { factoryWithTwo, cleanup } = useFactoryNet();

describe('a member’s dev servers on a factory', () => {

  it('a port is theirs only when its folder is theirs alone and nothing else holds it', () => {
    const at = (pid: number, port: number, host = '127.0.0.1'): Listener => ({ pid, port, host, comm: 'node' });
    const facts = new Map<number, ProcFacts>([
      [1, { env: '', cwd: '/w/bob', cmdline: 'vite' }],
      [2, { env: '', cwd: '/var/db', cmdline: 'postgres' }],
      [3, { env: '', cwd: '/shop', cmdline: 'vite' }],
      [4, { env: '', cwd: '/shop/.wt/alice', cmdline: 'vite' }],
    ]);
    const workspaces = [
      { id: 'bob', path: '/w/bob' },
      { id: 'bob-main', path: '/shop' },
      { id: 'alice', path: '/shop/.wt/alice' },
    ];
    const listeners = [
      at(1, 5173, '::'),
      // His server on ::1, a database on 127.0.0.1, one port.
      at(1, 5432, '::1'),
      at(2, 5432),
      at(3, 3000, '0.0.0.0'),
      // Alice's worktree inside the main folder he chats in.
      at(4, 3001),
    ];
    const his = (id: string) => id.startsWith('bob');
    const ports = (list: typeof workspaces, self = 99) => memberServers({ listeners, facts }, list, his, self).map((s) => `${s.host}:${s.port}`).sort();
    expect(ports(workspaces)).toEqual(['127.0.0.1:3000', '::1:5173']);
    // Another member's chat in the same main folder: whose server it is can't be told.
    expect(ports([...workspaces, { id: 'alice-main', path: '/shop' }])).toEqual(['::1:5173']);
    // Beluga's own port is never one.
    expect(ports(workspaces, 1)).toEqual(['127.0.0.1:3000']);
  });
});
