import { describe, expect, it } from 'vitest';
import { type DiagnoseInput, diagnose } from '../src/companion/diagnose.js';
import type { DialAttempt } from '../src/companion/protocol.js';

const p2p = (outcome: DialAttempt['outcome'], code?: string): DialAttempt => ({ way: 'p2p', outcome, ...(code ? { code } : {}), ms: 2400 });
const relay = (outcome: DialAttempt['outcome'], code?: string): DialAttempt => ({ way: 'relay', outcome, ...(code ? { code } : {}), ms: 3100 });
const report = (tried: DialAttempt[], dht: 'ok' | 'unreachable' | 'unknown', found: 'yes' | 'no' | 'unknown', recordAge?: number): DiagnoseInput['report'] => ({ tried, dht, found, ...(recordAge !== undefined ? { recordAge } : {}) });
const problem = (input: DiagnoseInput): string => diagnose(input).problem;

describe('what went wrong, in words', () => {
  it('says the phone is offline before blaming the Mac', () => {
    expect(problem({ stage: 'link', online: false, report: report([p2p('timeout'), relay('unreachable')], 'unreachable', 'unknown') })).toBe('offline');
  });

  it('tells a network that blocks the DHT from a Mac that isn’t there', () => {
    expect(problem({ stage: 'link', online: true, report: report([p2p('timeout'), relay('skipped', 'NO_RELAY')], 'unreachable', 'unknown') })).toBe('dht-blocked');
    expect(problem({ stage: 'link', online: true, report: report([p2p('not-found', 'PEER_NOT_FOUND'), relay('skipped', 'NO_RELAY')], 'ok', 'no') })).toBe('mac-offline');
    // An old relay record and nothing answering: the Mac went away a while ago.
    expect(problem({ stage: 'link', online: true, report: report([p2p('timeout'), relay('not-found', '530')], 'ok', 'unknown', 3 * 3600_000) })).toBe('mac-offline');
  });

  it('keeps trying by itself when the Mac is there but its relay is restarting (Kayra’s dorm Wi-Fi, BLG-126)', () => {
    const d = diagnose({ stage: 'link', online: true, report: report([p2p('unreachable', 'HOLEPUNCH_ABORTED'), relay('unreachable')], 'ok', 'yes') });
    expect(d).toMatchObject({ problem: 'relay-down', auto: true, retry: true });
    expect(problem({ stage: 'link', online: true, report: report([p2p('timeout'), relay('skipped', 'NO_RELAY')], 'ok', 'yes') })).toBe('relay-down');
  });

  it('says the Mac is there but this network won’t connect them', () => {
    const d = diagnose({ stage: 'pair', online: true, report: report([p2p('unreachable', 'HOLEPUNCH_ABORTED'), relay('failed')], 'ok', 'yes') });
    expect(d.problem).toBe('no-path');
    expect(d.tryThis).toMatch(/mobile data/);
    expect(d.retry).toBe(true);
    // The codes are in the "Why?" sheet, never on the surface.
    expect(`${d.title} ${d.body} ${d.tryThis}`).not.toMatch(/HOLEPUNCH|[A-Z]{4,}_/);
  });

  it('reads an older PC’s own words for "update me" as that', () => {
    expect(problem({ stage: 'link', closeCode: 4002, reason: 'Update Beluga on your PC' })).toBe('update-mac');
  });

  it('knows pairings that are closed, used, wrong or full', () => {
    expect(problem({ stage: 'pair', online: true, report: report([p2p('not-found', 'PEER_NOT_FOUND'), relay('skipped', 'NO_RELAY')], 'ok', 'no') })).toBe('pairing-gone');
    expect(problem({ stage: 'pair', refusal: 'expired' })).toBe('pairing-gone');
    expect(diagnose({ stage: 'pair', refusal: 'used' }).body).toMatch(/one phone/);
    expect(problem({ stage: 'pair', refusal: 'unverified' })).toBe('pairing-wrong');
    expect(problem({ stage: 'pair', refusal: 'full' })).toBe('pairing-full');
    expect(problem({ stage: 'pair', refusal: 'busy' })).toBe('pairing-busy');
  });

  it('asks for the right update, and knows a removed phone', () => {
    expect(problem({ stage: 'link', closeCode: 4002, reason: 'Update Beluga on your Mac' })).toBe('update-mac');
    expect(problem({ stage: 'link', closeCode: 4002, reason: 'Update the Beluga app' })).toBe('update-app');
    expect(problem({ stage: 'pair', refusal: 'version-mac' })).toBe('update-mac');
    expect(diagnose({ stage: 'link', closeCode: 4010 })).toMatchObject({ problem: 'removed', action: 'pair-again', retry: false });
  });

  it('tells a phone the Mac no longer knows to pair again', () => {
    expect(diagnose({ stage: 'link', online: true, report: { ...report([p2p('refused'), relay('skipped', 'NO_RELAY')], 'ok', 'yes')!, removed: true } })).toMatchObject({ problem: 'removed', action: 'pair-again', retry: false });
  });

  it('falls back to a plain "didn’t answer"', () => {
    expect(problem({ stage: 'link' })).toBe('unknown');
  });
});
