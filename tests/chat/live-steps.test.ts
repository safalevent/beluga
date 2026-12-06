import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ChatClaude } from '../../src/core/chat/claude.js';
import { chatPeople, claudeLine } from '../../src/core/chat-people.js';
import { reduceNetwork, initialNetwork } from '../../src/core/network-store.js';
import { LIVE_STEP_MAX, liveStep, liveStepLine } from '../../src/shared/live-step.js';
import { LinkMessage } from '../../src/net/mesh/wire.js';
import type { LiveClaude, PersonView } from '../../src/net/mesh/views.js';
import { liveDetail, liveLine } from '../../packages/mac/src/network/chat-model.js';
import { type Crowd, type Person, befriend, crowd, settle } from '../mesh/helpers.js';

/** BLG-1191: what an agent answering in a chat is doing, for everyone in the chat. */

describe('a step in a few words', () => {
  it('comes from the tool’s name only: no path, command or text crosses', () => {
    expect(liveStep('Bash cat ~/secret/notes.txt')).toBe('Running a command');
    expect(liveStep('Read src/payments/keys.ts')).toBe('Reading files');
    expect(liveStep('Edit src/app.ts')).toBe('Editing files');
    expect(liveStep('Grep password')).toBe('Looking through files');
    expect(liveStep('WebSearch beluga release')).toBe('Searching the web');
    expect(liveStep('WebFetch https://example.com/private')).toBe('Reading a web page');
    expect(liveStep('mcp__claude-in-chrome__computer')).toBe('Using the browser');
    expect(liveStep('mcp__beluga_phone__phone_screenshot')).toBe('Taking a screenshot');
    expect(liveStep('mcp__beluga_phone__phone_tap')).toBe('Using the phone');
    expect(liveStep('ask_person mia')).toBe('Asking a friend’s agent');
    expect(liveStep('mcp__beluga__send_file')).toBe('Moving files');
    expect(liveStep('task_update BLG-1')).toBe('Updating the board');
    expect(liveStep('mcp__linear__create_issue secret title')).toBe('Using a tool');
    expect(liveStep('SomethingNew x')).toBe('Working');
    expect(liveStep('')).toBe('Working');
    for (const line of ['Bash rm -rf /Users/kay/thing', 'Read /Users/kay/.env']) expect(liveStep(line)).not.toMatch(/Users|rm|env/);
  });

  it('reads with its count: “Running a command · step 4”', () => {
    expect(liveStepLine('Running a command', 4)).toBe('Running a command · step 4');
    expect(liveStepLine('Reading files', undefined)).toBe('Reading files');
    expect(liveStepLine(undefined, 2)).toBe('step 2');
    expect(liveStepLine(undefined, 0)).toBe('');
  });
});

describe('the live frame', () => {
  it('carries the step and count; an older Mac’s has neither, and a bad one is dropped alone', () => {
    expect(LinkMessage.parse({ t: 'live', for: 'm1', state: 'thinking', step: 'Reading files', n: 3 })).toMatchObject({ step: 'Reading files', n: 3 });
    const old = LinkMessage.parse({ t: 'live', for: 'm1', state: 'thinking' });
    expect(old).not.toHaveProperty('step');
    expect(old).not.toHaveProperty('n');
    const bad = LinkMessage.parse({ t: 'live', for: 'm1', state: 'thinking', step: 'x'.repeat(LIVE_STEP_MAX + 1), n: -1 });
    expect(bad).toMatchObject({ t: 'live', for: 'm1', state: 'thinking' });
    expect((bad as { step?: string }).step).toBeUndefined();
    expect((bad as { n?: number }).n).toBeUndefined();
  });

  it('the store keeps the step on the live row', () => {
    const next = reduceNetwork(initialNetwork, { type: 'net_live', conversation: 'dm:x', state: 'thinking', live: { peerId: 'p-mia', name: 'Mia', for: 'm1', since: 1, step: 'Taking a screenshot', steps: 2 } });
    expect(next.network.live?.['dm:x']?.[0]).toMatchObject({ step: 'Taking a screenshot', steps: 2 });
  });
});

describe('the chat’s answering row', () => {
  const mia: LiveClaude = { peerId: 'p-mia', name: 'Mia', for: 'm1', since: 1, step: 'Running a command', steps: 4 };
  it('says what the newest one is doing; nothing from an older Mac', () => {
    expect(liveLine([mia], 'me')).toBe('Mia’s agent is answering…');
    expect(liveDetail([mia])).toBe('Running a command · step 4');
    expect(liveDetail([{ ...mia, step: undefined, steps: undefined }])).toBe('');
  });

  it('the people panel says it too', () => {
    const person = { peerId: 'p-mia', name: 'Mia', online: true, presence: { state: 'online' } } as unknown as PersonView;
    const [p] = chatPeople({ conversation: 'dm:p-mia', others: [person], live: [mia], tasks: [] });
    expect(claudeLine(p!)).toBe('Agent: Running a command');
    const [plain] = chatPeople({ conversation: 'dm:p-mia', others: [person], live: [{ ...mia, step: undefined }], tasks: [] });
    expect(claudeLine(plain!)).toBe('Agent answering');
  });
});

describe('over the network', () => {
  let net: Crowd;
  beforeAll(async () => {
    net = await crowd();
  }, 30_000);
  afterAll(async () => {
    await net?.close();
  });
  const id = (p: Person): string => p.identity.peerId;

  it('your agent’s turn tells your friend each step in a few words, then goes idle', async () => {
    const [ann, bob] = await Promise.all([net.add('ann-steps'), net.add('bob-steps')]);
    await befriend(ann, bob);
    const heard: Array<{ state: string; step?: string; steps?: number }> = [];
    bob.mesh.on('live', (e) => heard.push({ state: e.state, ...(e.step ? { step: e.step } : {}), ...(e.steps ? { steps: e.steps } : {}) }));
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => (release = r));
    const claude = new ChatClaude({
      mesh: ann.mesh,
      answer: async () => 'no tools',
      act: async (_conversation, _prompt, onStep) => {
        onStep?.('Read /Users/ann/secret/plan.md');
        onStep?.('Bash npm test -- --token abc');
        await held;
        return 'done';
      },
      policy: () => 'everyone',
      trustOf: () => 'ask',
    });
    const conv = `dm:${id(bob)}`;
    ann.mesh.post(conv, 'run the tests', { ask: { to: [id(ann)] } });
    await settle(() => heard.some((h) => h.step === 'Running a command'));
    const last = heard.filter((h) => h.step).at(-1)!;
    expect(last).toEqual({ state: 'thinking', step: 'Running a command', steps: 2 });
    expect(JSON.stringify(heard)).not.toMatch(/secret|token|npm/);
    release();
    await settle(() => heard.at(-1)?.state === 'idle');
    expect(heard.at(-1)).toEqual({ state: 'idle' });
    claude.stop();
  });
});
