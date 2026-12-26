import { mkdtempSync, mkdirSync, readFileSync, statSync, utimesSync, writeFileSync, existsSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { type RunProgram, type StoreDoc, keychainService, shareMcpSignIns, withMainMcp } from '../src/agent/runtime/claude/mcp-sign-ins.js';

const LOGIN = { accessToken: 'login-a', refreshToken: 'login-r', expiresAt: 5 };
const server = (token: string, expiresAt: number) => ({ serverName: 'linear', serverUrl: 'https://mcp.example/sse', accessToken: token, refreshToken: `${token}-r`, expiresAt });

/** What an added subscription gets of a sign-in: all but the refresh token. */
const lent = (token: string, expiresAt: number) => {
  const { refreshToken: _, ...rest } = server(token, expiresAt);
  return rest;
};
const NOW = 5;

describe('withMainMcp', () => {
  // A refresh token works once: with it in two stores, the first refresh left the other with a dead one (invalid_grant).
  it('lends the servers the added subscription has no sign-in for, and leaves its own login as it is, without the refresh token', () => {
    const main: StoreDoc = { claudeAiOauth: { accessToken: 'main-login' }, mcpOAuth: { 'linear|1': server('main', 10) }, mcpOAuthClientConfig: { 'linear|1': { clientSecret: 'c' } } };
    const sub: StoreDoc = { claudeAiOauth: LOGIN };
    expect(withMainMcp(sub, main, NOW)).toEqual({ claudeAiOauth: LOGIN, mcpOAuth: { 'linear|1': lent('main', 10) }, mcpOAuthClientConfig: { 'linear|1': { clientSecret: 'c' } } });
  });

  // Some servers end a client's older sign-in when it signs in again: one made there with Main's client would end Main's.
  it('never lends the client Main registered', () => {
    const main: StoreDoc = { mcpOAuth: { 'a|1': { ...server('main', 10), clientId: 'main-client', clientSecret: 's', redirectUri: 'http://localhost:3118/callback' } } };
    expect(withMainMcp({}, main, NOW)).toEqual({ mcpOAuth: { 'a|1': lent('main', 10) } });
    // A sign-in waiting for the browser there has emptied its tokens: it needs its own client to finish.
    const waiting: StoreDoc = { mcpOAuth: { 'a|1': { accessToken: '', clientId: 'its-own', redirectUri: 'http://localhost:4000/callback' } } };
    expect(withMainMcp(waiting, main, NOW)).toEqual({ mcpOAuth: { 'a|1': { ...lent('main', 10), clientId: 'its-own', redirectUri: 'http://localhost:4000/callback' } } });
  });

  it('never lends a sign-in that has expired: only Main can refresh it', () => {
    const sub: StoreDoc = { claudeAiOauth: LOGIN };
    expect(withMainMcp(sub, { mcpOAuth: { 'a|1': server('main', 4) } }, NOW)).toBe(sub);
  });

  it('lends again over a lent one, never over a sign-in made there', () => {
    const main: StoreDoc = { mcpOAuth: { 'a|1': server('main-a', 20), 'b|2': server('main-b', 20) } };
    const sub: StoreDoc = { claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': lent('old-a', 10), 'b|2': server('sub-b', 10) } };
    expect(withMainMcp(sub, main, NOW)).toEqual({ claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': lent('main-a', 20), 'b|2': server('sub-b', 10) } });
    // It may be a sign-in made there, on a server that gives no refresh token and no end.
    const noEnd = (token: string): StoreDoc => ({ mcpOAuth: { 'a|1': { accessToken: token } } });
    const own = noEnd('made-there');
    expect(withMainMcp(own, noEnd('main'), NOW)).toBe(own);
  });

  it('takes the refresh token back out of a whole copy an older Beluga made, also once Main’s sign-in has expired', () => {
    const whole = (at: number): StoreDoc => ({ mcpOAuth: { 'a|1': server('same', at) } });
    expect(withMainMcp(whole(10), whole(10), NOW)).toEqual({ mcpOAuth: { 'a|1': lent('same', 10) } });
    expect(withMainMcp(whole(4), whole(4), NOW)).toEqual({ mcpOAuth: { 'a|1': lent('same', 4) } });
    // A server that keeps its refresh token: the later access token stays.
    expect(withMainMcp(whole(30), whole(15), NOW)).toEqual({ mcpOAuth: { 'a|1': lent('same', 30) } });
  });

  it('the first time, takes the refresh token out of an older copy even when Main has none to lend, and never on a stub of Main’s', () => {
    const sub: StoreDoc = { mcpOAuth: { 'a|1': server('old-copy', 2), 'b|2': server('made-there', 2) } };
    const main: StoreDoc = { mcpOAuth: { 'a|1': server('main', 4), 'b|2': { serverName: 'b', discoveryState: {} } } };
    expect(withMainMcp(sub, main, NOW, true)).toEqual({ mcpOAuth: { 'a|1': lent('old-copy', 2), 'b|2': server('made-there', 2) } });
    // One Claude Code emptied since still has Main's client.
    const emptied: StoreDoc = { mcpOAuth: { 'a|1': { accessToken: '', clientId: 'main-client' } } };
    expect(withMainMcp(emptied, { mcpOAuth: { 'a|1': { ...server('main', 4), clientId: 'main-client' } } }, NOW, true)).toEqual({ mcpOAuth: { 'a|1': { accessToken: '' } } });
  });

  it('fills a stub with no tokens (or ones Claude Code emptied), never copies one, and keeps a client registration it has', () => {
    const main: StoreDoc = { mcpOAuth: { 'a|1': server('main-a', 10), 'b|2': { serverName: 'b', discoveryState: {} }, 'c|3': server('main-c', 10) }, mcpOAuthClientConfig: { 'a|1': { clientSecret: 'main' } } };
    const sub: StoreDoc = { mcpOAuth: { 'a|1': { serverName: 'a', discoveryState: {} }, 'c|3': { accessToken: '', refreshToken: '', expiresAt: 0 } }, mcpOAuthClientConfig: { 'a|1': { clientSecret: 'sub' } } };
    expect(withMainMcp(sub, main, NOW)).toEqual({ mcpOAuth: { 'a|1': lent('main-a', 10), 'c|3': lent('main-c', 10) }, mcpOAuthClientConfig: { 'a|1': { clientSecret: 'sub' } } });
  });
});

describe('keychainService', () => {
  it('names the item as Claude Code does: none for ~/.claude, a hash of the folder for another', () => {
    expect(keychainService()).toBe('Claude Code-credentials');
    const dir = '/Users/me/.beluga/subscriptions/claude/sub-aaaaaaaa';
    expect(keychainService(dir)).toBe(`Claude Code-credentials-${createHash('sha256').update(dir).digest('hex').slice(0, 8)}`);
  });
});

/** A Keychain in memory, through the `security` commands Claude Code runs. */
function keychain(items: Record<string, StoreDoc>) {
  const calls: string[][] = [];
  const run: RunProgram = async (_file, args, input) => {
    const argv = input ? input.trim().match(/"[^"]*"|\S+/g)!.map((w) => w.replace(/^"|"$/g, '')) : [...args];
    calls.push(argv);
    const at = (flag: string): string => argv[argv.indexOf(flag) + 1]!;
    if (argv[0] === 'find-generic-password') {
      const doc = items[at('-s')];
      return doc ? { code: 0, stdout: `${JSON.stringify(doc)}\n` } : { code: 44, stdout: '' };
    }
    if (argv[0] === 'add-generic-password') {
      items[at('-s')] = JSON.parse(Buffer.from(at('-X'), 'hex').toString('utf8')) as StoreDoc;
      return { code: 0, stdout: '' };
    }
    return { code: 1, stdout: '' };
  };
  return { items, calls, run };
}

const tmp = (): string => mkdtempSync(path.join(os.tmpdir(), 'beluga-mcp-sign-ins-'));
const env = { USER: 'me' } as NodeJS.ProcessEnv;

describe('shareMcpSignIns on a Mac', () => {
  it('copies Main’s MCP sign-ins into the added subscription’s item, and never writes Main’s', async () => {
    const dir = tmp();
    const main = { claudeAiOauth: { accessToken: 'main-login' }, mcpOAuth: { 'a|1': server('main', 10) } };
    const kc = keychain({ [keychainService()]: main, [keychainService(dir)]: { claudeAiOauth: LOGIN } });
    expect(await shareMcpSignIns(dir, { platform: 'darwin', now: () => NOW, run: kc.run, env, mainDir: tmp() })).toBe('copied');
    expect(kc.items[keychainService(dir)]).toEqual({ claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': lent('main', 10) } });
    expect(kc.items[keychainService()]).toBe(main);
    const writes = kc.calls.filter((c) => c[0] === 'add-generic-password');
    expect(writes.map((c) => c[c.indexOf('-s') + 1])).toEqual([keychainService(dir)]);
    expect(writes[0]![writes[0]!.indexOf('-a') + 1]).toBe('me');
    expect(existsSync(path.join(dir, '.storage-write.lock'))).toBe(false);
  });

  it('replaces an older copy Main has refreshed since, the first time only: after that it is a sign-in made there', async () => {
    const dir = tmp();
    const kc = keychain({ [keychainService()]: { mcpOAuth: { 'a|1': server('main', 20) } }, [keychainService(dir)]: { claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': server('old-copy', 10) } } });
    const share = () => shareMcpSignIns(dir, { platform: 'darwin', now: () => NOW, run: kc.run, env, mainDir: tmp() });
    expect(await share()).toBe('copied');
    expect(kc.items[keychainService(dir)]).toEqual({ claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': lent('main', 20) } });
    kc.items[keychainService(dir)] = { claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': server('made-there', 10) } };
    expect(await share()).toBe('same');
  });

  it('a sign-in made there while Main had no store stays once Main has one', async () => {
    const dir = tmp();
    const made = { claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': server('made-there', 10) } };
    const kc = keychain({ [keychainService(dir)]: made });
    const share = () => shareMcpSignIns(dir, { platform: 'darwin', now: () => NOW, run: kc.run, env, mainDir: tmp() });
    await share();
    kc.items[keychainService()] = { mcpOAuth: { 'a|1': server('main', 20) } };
    await share();
    expect(kc.items[keychainService(dir)]).toEqual(made);
  });

  it('writes nothing when there is nothing new, or the added one isn’t signed in yet', async () => {
    const dir = tmp();
    const kc = keychain({ [keychainService()]: { mcpOAuth: { 'a|1': server('main', 10) } } });
    expect(await shareMcpSignIns(dir, { platform: 'darwin', now: () => NOW, run: kc.run, env, mainDir: tmp() })).toBe('skipped');
    kc.items[keychainService(dir)] = { claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': server('sub', 10) } };
    expect(await shareMcpSignIns(dir, { platform: 'darwin', now: () => NOW, run: kc.run, env, mainDir: tmp() })).toBe('same');
    expect(kc.calls.some((c) => c[0] === 'add-generic-password')).toBe(false);
  });

  it('reads Main from its file when the Keychain has no item, as Claude Code does', async () => {
    const dir = tmp();
    const mainDir = tmp();
    writeFileSync(path.join(mainDir, '.credentials.json'), JSON.stringify({ mcpOAuth: { 'a|1': server('file', 30) } }));
    const kc = keychain({ [keychainService(dir)]: { claudeAiOauth: LOGIN } });
    expect(await shareMcpSignIns(dir, { platform: 'darwin', now: () => NOW, run: kc.run, env, mainDir })).toBe('copied');
    expect(kc.items[keychainService(dir)]).toEqual({ claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': lent('file', 30) } });
  });

  it('waits for Claude Code’s lock, and takes one left behind', async () => {
    const dir = tmp();
    const kc = keychain({ [keychainService()]: { mcpOAuth: { 'a|1': server('main', 10) } }, [keychainService(dir)]: { claudeAiOauth: LOGIN } });
    const lock = path.join(dir, '.storage-write.lock');
    mkdirSync(lock);
    const waits: number[] = [];
    const sleep = async (ms: number): Promise<void> => {
      waits.push(ms);
      if (waits.length === 2) await import('node:fs/promises').then((f) => f.rmdir(lock));
    };
    expect(await shareMcpSignIns(dir, { platform: 'darwin', now: () => NOW, run: kc.run, env, mainDir: tmp(), sleep })).toBe('copied');
    expect(waits).toHaveLength(2);

    mkdirSync(lock);
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    kc.items[keychainService()] = { mcpOAuth: { 'a|1': server('main', 20) } };
    expect(await shareMcpSignIns(dir, { platform: 'darwin', now: () => NOW, run: kc.run, env, mainDir: tmp(), sleep: async () => undefined })).toBe('copied');
    expect(existsSync(lock)).toBe(false);
  });

  it('gives up, writing nothing, while the lock stays held', async () => {
    const dir = tmp();
    const kc = keychain({ [keychainService()]: { mcpOAuth: { 'a|1': server('main', 10) } }, [keychainService(dir)]: { claudeAiOauth: LOGIN } });
    mkdirSync(path.join(dir, '.storage-write.lock'));
    expect(await shareMcpSignIns(dir, { platform: 'darwin', now: () => NOW, run: kc.run, env, mainDir: tmp(), sleep: async () => undefined })).toBe('skipped');
    expect(kc.items[keychainService(dir)]).toEqual({ claudeAiOauth: LOGIN });
  });
});

describe('shareMcpSignIns elsewhere', () => {
  it('on Linux, writes the added folder’s own file, readable by you alone', async () => {
    const dir = tmp();
    const mainDir = tmp();
    writeFileSync(path.join(mainDir, '.credentials.json'), JSON.stringify({ claudeAiOauth: { accessToken: 'main-login' }, mcpOAuth: { 'a|1': server('main', 10) } }));
    writeFileSync(path.join(dir, '.credentials.json'), JSON.stringify({ claudeAiOauth: LOGIN }), { mode: 0o600 });
    expect(await shareMcpSignIns(dir, { platform: 'linux', now: () => NOW, mainDir })).toBe('copied');
    expect(JSON.parse(readFileSync(path.join(dir, '.credentials.json'), 'utf8'))).toEqual({ claudeAiOauth: LOGIN, mcpOAuth: { 'a|1': lent('main', 10) } });
    // Windows has no file modes (a file reads as 0666 there): the mode is checked where it exists.
    if (process.platform !== 'win32') expect(statSync(path.join(dir, '.credentials.json')).mode & 0o777).toBe(0o600);
    expect(JSON.parse(readFileSync(path.join(mainDir, '.credentials.json'), 'utf8')).claudeAiOauth).toEqual({ accessToken: 'main-login' });
  });
});
