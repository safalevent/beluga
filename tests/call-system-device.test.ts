import { describe, expect, it } from 'vitest';
import { COMMUNICATIONS, callDevice } from '../packages/mac/src/call/system-device.js';

describe('the device a call uses when none is picked (BLG-1293)', () => {
  it('on Windows, the default communications device, not the default device', () => {
    expect(callDevice(undefined, 'windows')).toBe(COMMUNICATIONS);
    expect(callDevice('', 'windows')).toBe(COMMUNICATIONS);
  });

  it('a picked device always wins', () => {
    expect(callDevice('usb-headset', 'windows')).toBe('usb-headset');
    expect(callDevice('usb-headset', 'mac')).toBe('usb-headset');
  });

  it('on macOS and Linux, nothing is asked for: the system has one default', () => {
    expect(callDevice(undefined, 'mac')).toBeUndefined();
    expect(callDevice(undefined, 'linux')).toBeUndefined();
  });
});
