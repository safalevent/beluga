import { describe, expect, it } from 'vitest';
import { PowerSaver } from '../src/core/power-saver.js';
import {
  ON_MAINS,
  type RunText,
  lowPowerOn,
  onBattery,
  windowsOnBattery,
  windowsPowerReader,
} from '../src/core/power-source.js';
import { Store, initialState } from '../src/core/store.js';

const flush = () => new Promise((r) => setImmediate(r));

describe('Low Power mode (BLG-621)', () => {
  it('reads the Mac’s power from pmset', () => {
    expect(onBattery("Now drawing from 'Battery Power'\n -InternalBattery-0\t80%; discharging;")).toBe(true);
    expect(onBattery("Now drawing from 'AC Power'\n -InternalBattery-0\t100%; charged;")).toBe(false);
    expect(onBattery('')).toBe(false);
    expect(lowPowerOn('System-wide power settings:\n powermode            1\n')).toBe(true);
    expect(lowPowerOn(' lowpowermode         1\n')).toBe(true);
    expect(lowPowerOn(' powermode            2\n lowpowermode 0\n')).toBe(false);
  });

  it('follows the setting, and only looks at the power when it’s “On battery”', async () => {
    const store = new Store(initialState('room', 'auto'));
    let looks = 0;
    let battery = true;
    const saver = new PowerSaver({ store, read: async () => (looks++, { battery, lowPower: false }), lookMs: 60_000 });
    expect(store.getState().powerSaving).toBe(false);
    expect(looks).toBe(0);
    store.dispatch({ type: 'prefs', prefs: { lowPower: 'always' } });
    expect(store.getState().powerSaving).toBe(true);
    expect(looks).toBe(0);
    store.dispatch({ type: 'prefs', prefs: { lowPower: 'battery' } });
    await flush();
    expect(looks).toBe(1);
    expect(store.getState().powerSaving).toBe(true);
    battery = false;
    store.dispatch({ type: 'prefs', prefs: { lowPower: 'off' } });
    expect(store.getState().powerSaving).toBe(false);
    store.dispatch({ type: 'prefs', prefs: { lowPower: 'battery' } });
    await flush();
    expect(store.getState().powerSaving).toBe(false);
    saver.stop();
  });
});

describe('Windows on battery (BLG-636)', () => {
  const runner = (...outs: (string | undefined | Error)[]) => {
    const calls: { file: string; args: readonly string[]; timeoutMs: number }[] = [];
    const run: RunText = async (file, args, timeoutMs) => {
      calls.push({ file, args, timeoutMs });
      const out = outs.length > 1 ? outs.shift() : outs[0];
      if (out instanceof Error) throw out;
      return out;
    };
    return { run, calls };
  };

  it('reads Win32_Battery’s BatteryStatus: discharging, low or critical is on battery', () => {
    expect(windowsOnBattery('1\r\n')).toBe(true);
    expect(windowsOnBattery('4')).toBe(true);
    expect(windowsOnBattery('5')).toBe(true);
    expect(windowsOnBattery('2\r\n')).toBe(false);
    expect(windowsOnBattery('3')).toBe(false);
    expect(windowsOnBattery('6')).toBe(false);
    expect(windowsOnBattery('11')).toBe(false);
    expect(windowsOnBattery('2\r\n1\r\n')).toBe(true);
    expect(windowsOnBattery('')).toBe(false);
  });

  it('is on mains when PowerShell fails, is slow or throws, and asks again next time', async () => {
    const { run, calls } = runner(undefined, new Error('spawn powershell.exe ENOENT'), '1');
    const read = windowsPowerReader(run);
    expect(await read()).toEqual(ON_MAINS);
    expect(await read()).toEqual(ON_MAINS);
    expect(await read()).toEqual({ battery: true, lowPower: false });
    expect(calls).toHaveLength(3);
  });

  it('remembers a desktop (no battery) and never asks again', async () => {
    const { run, calls } = runner('\r\n');
    const read = windowsPowerReader(run);
    expect(await read()).toEqual(ON_MAINS);
    expect(await read()).toEqual(ON_MAINS);
    expect(calls).toHaveLength(1);
  });
});
