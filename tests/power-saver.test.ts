import { describe, expect, it } from 'vitest';
import { lowPowerOn, onBattery, windowsOnBattery } from '../src/core/power-source.js';

describe('Low Power mode (BLG-621)', () => {
  it('reads the Mac’s power from pmset', () => {
    expect(onBattery("Now drawing from 'Battery Power'\n -InternalBattery-0\t80%; discharging;")).toBe(true);
    expect(onBattery("Now drawing from 'AC Power'\n -InternalBattery-0\t100%; charged;")).toBe(false);
    expect(onBattery('')).toBe(false);
    expect(lowPowerOn('System-wide power settings:\n powermode            1\n')).toBe(true);
    expect(lowPowerOn(' lowpowermode         1\n')).toBe(true);
    expect(lowPowerOn(' powermode            2\n lowpowermode 0\n')).toBe(false);
  });
});

describe('Windows on battery (BLG-636)', () => {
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
});
