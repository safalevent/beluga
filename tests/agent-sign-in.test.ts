import { describe, expect, it, vi } from 'vitest';
import { AgentSignIns, type InAppSignIn, answerTo } from '../src/machines/agent-install/sign-in.js';
import type { Live } from '../src/machines/setup.js';
import { waitFor } from './helpers.js';

/** Signing in to an agent with no terminal (BLG-1980): the browser first, a pasted code when that can't be. */

class Program implements Live {
  readonly wrote: string[] = [];
  killed = false;
  private out: (t: string) => void = () => undefined;
  private exit: (c: number | null) => void = () => undefined;
  constructor(readonly args: readonly string[]) {}
  onOut(l: (t: string) => void): void { this.out = l; }
  onExit(l: (c: number | null) => void): void { this.exit = l; }
  write(t: string): void { this.wrote.push(t); }
  kill(): void { this.killed = true; }
  says(t: string): void { this.out(t); }
  ends(c: number): void { this.exit(c); }
}

const HOW: InAppSignIn = { bin: 'agy', browser: { args: ['acp'], method: 'oauth-personal' }, code: { args: ['acp', '--login'], link: /https:\/\/accounts\.google\.com\/\S+(?=\s)/ } };

const setUp = () => {
  const programs: Program[] = [];
  const signedIn = vi.fn(async () => undefined);
  const signIns = new AgentSignIns({ how: (id) => (id === 'antigravity' ? HOW : undefined), spawn: (_file, args) => (programs.push(new Program(args)), programs.at(-1)!), signedIn });
  return { programs, signedIn, signIns, run: () => signIns.list()[0] };
};

describe('an agent’s sign-in inside Beluga', () => {
  it('ends by itself once its page is done; only agents that can are taken', async () => {
    const { programs, signedIn, signIns, run } = setUp();
    expect(signIns.start('codex')).toBe(false);
    expect(signIns.start('antigravity')).toBe(true);
    signIns.start('antigravity');
    expect(programs).toHaveLength(1);
    programs[0]!.says('{"jsonrpc":"2.0","result":{},');
    programs[0]!.says('"id":1}\n');
    expect(JSON.parse(programs[0]!.wrote[1]!)).toMatchObject({ method: 'authenticate', params: { methodId: 'oauth-personal' } });
    expect(run()).toEqual({ id: 'antigravity', state: 'browser' });
    programs[0]!.says('{"jsonrpc":"2.0","result":{},"id":2}\n');
    await waitFor(() => run()?.state === 'done');
    expect(signedIn).toHaveBeenCalledOnce();
  });

  it('without a browser it gives the link and takes the code; a wrong one says so and can be tried again', async () => {
    const { programs, signIns, run } = setUp();
    signIns.start('antigravity');
    programs[0]!.says('{"result":{},"id":1}\n{"error":{"code":-32603,"message":"No browser is available here"},"id":2}\n');
    programs[0]!.says('');
    expect(programs[0]!.killed).toBe(true);
    // Half a link is no link.
    programs[1]!.says('Open this link:\n\n  https://accounts.google.com/o/oauth2/auth?a=');
    expect(run()?.state).toBe('opening');
    programs[1]!.says('1&b=2\n\nThen paste');
    expect(run()).toEqual({ id: 'antigravity', state: 'code', url: 'https://accounts.google.com/o/oauth2/auth?a=1&b=2' });
    signIns.paste('antigravity', ' 4/ab\ncd ');
    expect(programs[1]!.wrote).toEqual(['4/abcd\n']);
    programs[1]!.ends(1);
    expect(run()).toMatchObject({ state: 'failed', error: expect.stringMatching(/code/) as string });
    signIns.start('antigravity');
    signIns.stop('antigravity');
    expect(programs[2]!.killed).toBe(true);
    expect(run()).toBeUndefined();
  });

  it('reads only a whole answer to its own question', () => {
    expect(answerTo('log line\n{"id":1,"result":{}}\n{"id":2,"res', 2)).toBeUndefined();
    expect(answerTo('{"id":2,"error":{"message":"no"}}\n', 2)).toEqual({ error: 'no' });
  });
});
