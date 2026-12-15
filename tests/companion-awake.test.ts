import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import { Awake, awakeFor } from '../src/companion/awake.js';

/** A caffeinate that's only a record of how it was started and whether it was stopped. */
function fakeSpawn() {
  const runs: Array<{ args: readonly string[]; killed: boolean }> = [];
  const spawn = (_cmd: string, args: readonly string[]) => {
    const run = { args, killed: false };
    runs.push(run);
    const child = Object.assign(new EventEmitter(), {
      kill: () => {
        run.killed = true;
        child.emit('exit', null);
        return true;
      },
    });
    return child as never;
  };
  return { runs, spawn };
}

describe('keeping the Mac awake for the phone (BLG-127)', () => {
  it('holds caffeinate only while a phone is paired and it is asked for', () => {
    const f = fakeSpawn();
    const a = new Awake({ spawn: f.spawn, platform: 'darwin' });
    a.set('always', false);
    a.set('off', true);
    expect(f.runs).toHaveLength(0);
    a.set('power', true);
    expect(f.runs).toHaveLength(1);
    expect(f.runs[0]!.args).toEqual(['-s', '-w', String(process.pid)]);
    // The same again changes nothing.
    a.set('power', true);
    expect(f.runs).toHaveLength(1);
    a.set('always', true);
    expect(f.runs[0]!.killed).toBe(true);
    expect(f.runs[1]!.args[0]).toBe('-i');
    expect(a.mode).toBe('always');
    // The last phone removed: the Mac may sleep again.
    a.set('always', false);
    expect(f.runs[1]!.killed).toBe(true);
    expect(a.mode).toBe('off');
  });

  it('holds systemd-inhibit on Linux and SetThreadExecutionState on Windows, both tied to this process', () => {
    const linux = fakeSpawn();
    new Awake({ spawn: linux.spawn, platform: 'linux' }).set('power', true);
    expect(linux.runs[0]!.args).toContain(`--pid=${process.pid}`);
    expect(linux.runs[0]!.args[0]).toBe('--what=sleep:idle');
    const windows = fakeSpawn();
    new Awake({ spawn: windows.spawn, platform: 'win32' }).set('always', true);
    expect(windows.runs[0]!.args.at(-1)).toContain(`Wait-Process -Id ${process.pid}`);
  });

  it('does nothing where it has no way to', () => {
    const f = fakeSpawn();
    new Awake({ spawn: f.spawn, platform: 'freebsd' }).set('always', true);
    expect(f.runs).toHaveLength(0);
  });
});

describe('a computer of yours stays reachable (BLG-1325)', () => {
  it('holds on power by itself when it is one of your computers, as set otherwise', () => {
    // A Mac mini that is your computer: off means on power, so your app can reach it while it's idle.
    expect(awakeFor('off', { phones: false, computer: true })).toEqual({ mode: 'power', wanted: true });
    expect(awakeFor('always', { phones: false, computer: true })).toEqual({ mode: 'always', wanted: true });
    // Your app's own Mac: only for a phone, as before.
    expect(awakeFor('off', { phones: true, computer: false })).toEqual({ mode: 'off', wanted: true });
    expect(awakeFor('power', { phones: false, computer: false })).toEqual({ mode: 'power', wanted: false });
    expect(awakeFor('power', { phones: true, computer: false })).toEqual({ mode: 'power', wanted: true });
  });
});
