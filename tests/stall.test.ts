import childProcess from 'node:child_process';
import fs from 'node:fs';
import { expect, it } from 'vitest';
import { type BlockingCall, onBlockingCall } from '../src/daemon/stall.js';

it('a blocking call is told by its program or function alone: its arguments and paths could be secret, and go to the log', () => {
  const told: BlockingCall[] = [];
  const stop = onBlockingCall((call) => told.push(call));
  childProcess.execFileSync(process.execPath, ['-e', '0', 'secret-argument'], { windowsHide: true });
  expect(() => fs.readFileSync('secret-name')).toThrow();
  stop();
  expect(told.map((c) => [c.name, c.start])).toEqual([['node', true], ['fs.readFileSync', false]]);
  expect(JSON.stringify(told)).not.toContain('secret');
  fs.existsSync('.');
  expect(told).toHaveLength(2);
});
