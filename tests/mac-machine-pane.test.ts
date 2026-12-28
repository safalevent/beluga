import { afterEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import { Store, initialState } from '../src/core/store.js';
import { DaemonServer } from '../src/daemon/server.js';
import { SocketClient } from '../src/ipc/socket-client.js';
import { isDemoMachine } from '../src/machines/demo.js';
import { MACHINE_REFUSED } from '../src/machines/coverage.js';
import { isMachineId, machineSocketUrl } from '../packages/mac/src/machines/pane-model.js';
import { TerminalManager } from '../src/terminal/pty-host.js';

/**
 * A pane draws with its computer's client (BLG-784): the window's view wraps a page on one of
 * your computers, the two are kept in step both ways, Back and Forward tell this Mac's pages from a
 * computer's, the window's memories are kept per computer, and the demo daemon serves its demo
 * computers' screens itself.
 */

const AWS = 'de30a1c0ffee0002';

describe('a page on a computer', () => {
  it('opens the computer’s screen at the daemon’s own address, and only for a computer id', () => {
    expect(machineSocketUrl('ws://127.0.0.1:4100', AWS)).toBe(`ws://127.0.0.1:4100/machine/${AWS}`);
    expect(machineSocketUrl('ws://127.0.0.1:4100/ws?x=1', AWS)).toBe(`ws://127.0.0.1:4100/machine/${AWS}`);
    expect(isMachineId(AWS)).toBe(true);
    expect(() => machineSocketUrl('ws://127.0.0.1:4100', '../daemon')).toThrow();
    expect(() => machineSocketUrl('ws://127.0.0.1:4100', 'DE30A1C0FFEE0002')).toThrow();
  });
});

describe('the demo daemon serves its computers’ screens', () => {
  const TOKEN = 't'.repeat(32);
  const cleanup: Array<() => Promise<void> | void> = [];
  afterEach(async () => {
    for (const fn of cleanup.splice(0).reverse()) await fn();
  });

  it('a screen on /machine/<demo id> is a machine screen of the same daemon: its state, and what a computer refuses', async () => {
    const store = new Store(initialState('demo room'));
    const terminals = new TerminalManager();
    const session = { store, intents: { subscribe: () => () => undefined }, attend: () => undefined, detach: () => undefined };
    const server = new DaemonServer({ session: session as never, token: TOKEN, version: '0.9.0', terminals });
    server.routeMachines((id, socket, hello) => (isDemoMachine(id) ? server.serveAsMachine(socket, hello) : socket.close(4404, 'No computers here')));
    const port = await server.listen();
    cleanup.push(() => server.close());
    const client = await SocketClient.connect({ url: `ws://127.0.0.1:${port}/machine/${AWS}`, token: TOKEN, kind: 'test', version: '0.9.0', connect: (url) => new WebSocket(url) as never, timeoutMs: 10_000 });
    cleanup.push(() => client.close());
    expect(client.store.getState().room).toBe(store.getState().room);
    await expect(client.call('daemon.stop')).rejects.toThrow(MACHINE_REFUSED);
    await expect(SocketClient.connect({ url: `ws://127.0.0.1:${port}/machine/0123456789abcdef`, token: TOKEN, kind: 'test', version: '0.9.0', connect: (url) => new WebSocket(url) as never, timeoutMs: 5_000 })).rejects.toThrow();
  });
});
