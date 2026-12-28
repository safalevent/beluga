import { describe, expect, it } from 'vitest';
import { type Live, SettingUp, type SetupDeps } from '../src/machines/setup.js';
import { claudeSignInLink, ghDeviceCode, setupLine } from '../src/machines/setup-model.js';

// What the tools print with no terminal (seen on a real run: .beluga/scratch/claude-login/).
const GH_OUT = '! First copy your one-time code: 8FF6-8DD1\nOpen this URL to continue in your web browser: https://github.com/login/device\n';
const CLAUDE_URL = 'https://claude.com/cai/oauth/authorize?code=true&client_id=x&response_type=code&redirect_uri=https%3A%2F%2Fplatform.claude.com%2Foauth%2Fcode%2Fcallback&state=s';
const CLAUDE_OUT = `Opening browser to sign in…\nIf the browser didn't open, visit: ${CLAUDE_URL}\nPaste code here if prompted > `;

describe('Set Up, as data', () => {
  it('reads gh’s code and Claude’s link off what they print', () => {
    expect(ghDeviceCode('! First copy your one-')).toBeUndefined();
    expect(ghDeviceCode(GH_OUT)).toEqual({ url: 'https://github.com/login/device', code: '8FF6-8DD1' });
    // gh 2.108 (seen on Windows) says it another way.
    const newer = '\n! One-time code (0507-DDCD) copied to clipboard\nOpen this URL to continue in your web browser: https://github.com/login/device\n';
    expect(ghDeviceCode(newer)).toEqual({ url: 'https://github.com/login/device', code: '0507-DDCD' });
    expect(ghDeviceCode('! One-time code (0507-DD')).toBeUndefined();
    // A wording gh hasn't used yet, once it has printed the device link.
    expect(ghDeviceCode('Your code is ABCD-1234\nGo to https://github.com/login/device\n')?.code).toBe('ABCD-1234');
    expect(ghDeviceCode('Your code is ABCD-1234\n')).toBeUndefined();
    expect(claudeSignInLink(CLAUDE_OUT)).toEqual({ url: CLAUDE_URL, paste: true });
  });
});

/** A program that prints and exits when told. */
function fakeLive(): Live & { said(text: string): void; exit(code: number): void; written: string[] } {
  const outs: Array<(t: string) => void> = [];
  const exits: Array<(c: number | null) => void> = [];
  const written: string[] = [];
  return {
    written,
    onOut: (l) => void outs.push(l),
    onExit: (l) => void exits.push(l),
    write: (t) => void written.push(t),
    kill: () => exits.forEach((l) => l(null)),
    said: (t) => outs.forEach((l) => l(t)),
    exit: (c) => exits.forEach((l) => l(c)),
  };
}

const tick = (): Promise<void> => new Promise((r) => setTimeout(r, 0));

function deps(over: Partial<SetupDeps> = {}) {
  const installed = new Set<string>(['winget', 'claude']);
  const ran: string[] = [];
  const lives: Array<ReturnType<typeof fakeLive> & { args: readonly string[] }> = [];
  const d: SetupDeps = {
    name: () => 'DESKTOP-JJENJP1',
    platform: 'windows',
    find: (p) => (installed.has(p) ? `C:\\bin\\${p}.exe` : undefined),
    ghState: async () => (installed.has('gh') ? 'signed_out' : 'missing'),
    claudeState: async () => 'signed_out',
    run: async (cmd) => {
      ran.push('sh' in cmd ? cmd.sh : [cmd.file, ...cmd.args].join(' '));
      if ('file' in cmd && cmd.args.includes('GitHub.cli')) installed.add('gh');
      return { code: 0, out: '' };
    },
    spawn: (_file, args) => {
      const l = Object.assign(fakeLive(), { args });
      lives.push(l);
      return l;
    },
    changed: () => undefined,
    ...over,
  };
  return { d, ran, lives };
}

describe('Set Up on the computer', () => {
  it('installs gh with winget, then gh and Claude sign in from the other device', async () => {
    const { d, ran, lives } = deps();
    const s = new SettingUp(d);
    const run = await s.start();
    expect(run.steps.map((x) => x.id)).toEqual(['gh.install', 'gh.signIn', 'claude.signIn']);
    await tick();
    expect(ran[0]).toContain('winget install --id GitHub.cli');
    // gh says its code: the run waits on you, with the link and the code.
    lives[0]!.said(GH_OUT);
    expect(s.status(run.id)).toMatchObject({ state: 'waiting' });
    expect(s.status(run.id)!.steps[1]!.signIn).toEqual({ url: 'https://github.com/login/device', code: '8FF6-8DD1' });
    expect(setupLine(s.status(run.id)!)).toBe('Sign gh in on DESKTOP-JJENJP1: enter 8FF6-8DD1 at github.com/login/device');
    lives[0]!.exit(0);
    await tick();
    expect(ran).toContain('C:\\bin\\gh.exe auth setup-git');
    // Claude's link; the code you paste goes into its sign-in.
    lives[1]!.said(CLAUDE_OUT);
    expect(s.status(run.id)!.steps[2]).toMatchObject({ state: 'waiting', signIn: { paste: true } });
    await s.ask({ id: run.id, paste: ' abc#def \n' });
    expect(lives[1]!.written).toEqual(['abc#def\n']);
    expect(s.status(run.id)!.steps[2]).toMatchObject({ state: 'active', detail: 'Checking the code…' });
    lives[1]!.exit(0);
    await tick();
    expect(s.status(run.id)).toMatchObject({ state: 'done' });
    expect(await s.start()).not.toMatchObject({ id: run.id });
  });
});

