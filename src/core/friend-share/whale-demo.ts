import { randomBytes } from 'node:crypto';
import type { Mesh } from '../../net/mesh/mesh.js';
import { type WhaleDef, readDef, wireDef } from '../sentinel/whale-def.js';
import { type WhaleMsg, isWhaleMsg, parseShareFrame } from './protocol.js';

/**
 * The demo's friends with a whale to share: each accepts yours after a moment, and with `offers` one of
 * theirs waits for your yes: one for both of you, or (`clone`) one to be yours alone. Once you accept, it brings back what it found on their computer.
 */

const DEF: WhaleDef = readDef({
  name: 'Release notes',
  icon: 'megaphone',
  look: { name: 'Plucky Doris', species: 'humpback', tint: 'lagoon', manner: 'friendly' },
  trigger: { kind: 'schedule', every: 'day', at: '09:00', missed: 'catch-up' },
  steps: [
    { kind: 'script', id: 'st-get', name: 'Get the merged pull requests', command: 'gh pr list --repo acme/bob-api --state merged --limit 20 --json number,title', cwd: 'home', timeoutSec: 60 },
    { kind: 'http', id: 'st-ask', name: 'See which are live', method: 'GET', url: 'https://staging.example.com/version', headers: { Authorization: 'Bearer $STAGING_KEY' }, timeoutSec: 30 },
    { kind: 'claude', id: 'st-write', name: 'Write the notes', prompt: 'Write short release notes for what is live since yesterday. Say what changed for people, not how.', where: 'mac' },
  ],
  access: 'look',
  limits: { minutes: 30, pauseAfter: 3 },
  paused: false,
});

/** One to be yours alone, with a place to fill in. */
const CLONE: WhaleDef = readDef({
  name: 'Morning mail',
  icon: 'eye',
  look: { name: 'Mellow Fitz', species: 'narwhal', tint: 'lilac', manner: 'careful' },
  trigger: { kind: 'schedule', every: 'day', at: '08:00', missed: 'catch-up' },
  steps: [{ kind: 'claude', id: 'st-read', name: 'Read the mail', prompt: 'Read the new mail of [your email address]. List only what I must act on, most urgent first.', where: 'mac' }],
  access: 'look',
  limits: { minutes: 30, pauseAfter: 3 },
  paused: true,
});

const REPORT = `Two changes went live since yesterday, and one waits

- **Refunds in one step.** Support no longer needs the second screen.
- **Faster checkout.** The payment page opens in half the time.
- *Invoices as PDF* is merged and goes out with the next deploy.`;

export function demoWhaleFriend(mesh: Mesh, you: string, pace: number, offers: false | 'mirror' | 'clone'): () => void {
  const timers = new Set<NodeJS.Timeout>();
  const later = (ms: number, fn: () => void): void => {
    const t = setTimeout(() => (timers.delete(t), fn()), ms * pace);
    timers.add(t);
    t.unref();
  };
  const send = (m: WhaleMsg): void => void mesh.sendShare(you, { f: randomBytes(9).toString('base64url'), m });
  const here = (id: string, more: object = {}): void => send({ k: 'whale_here', id, n: Date.now(), state: 'here', saw: Date.now(), can: true, ...more });
  const mine = `wh_demo${mesh.peerId.slice(0, 12)}`;
  const report = (id: string): void => {
    const at = Date.now();
    const run = { id: `run_${randomBytes(8).toString('hex')}`, sentinelId: 'sn_demo', by: 'schedule', trigger: { kind: 'schedule', summary: 'Every day at 9:00' }, state: 'done', startedAt: at - 41_000, endedAt: at, headline: 'Two changes went live since yesterday, and one waits', steps: DEF.steps.map((s) => ({ id: s.id, state: 'done', startedAt: at - 41_000, endedAt: at })), tasks: [] };
    const files = { 'report.md': REPORT, 'step-3.txt': REPORT };
    send({ k: 'whale_part', id, pack: randomBytes(9).toString('base64url'), i: 0, of: 1, data: JSON.stringify({ v: 1, history: false, run: { run, files, documents: {}, without: [], said: [] }, numbers: [] }) });
  };
  const offered = randomBytes(9).toString('base64url');
  let taken = false;
  const onShare = (from: string, raw: unknown): void => {
    const frame = from === you ? parseShareFrame(raw) : undefined;
    if (frame && 'ack' in frame && frame.ack === offered) taken = true;
    if (!frame || !('m' in frame) || !isWhaleMsg(frame.m)) return;
    mesh.sendShare(you, { ack: frame.f });
    const { m } = frame;
    if (m.k === 'whale_offer') later(1_200, () => (send({ k: 'whale_answer', id: m.id, yes: true }), later(300, () => here(m.id))));
    else if (m.k === 'whale_def') send({ k: 'whale_def', id: m.id, def: m.def, stamps: m.stamps, uses: true });
    else if (m.k === 'whale_part') send({ k: 'whale_got', id: m.id, pack: m.pack });
    else if (m.k === 'whale_here' && m.asks) here(m.id);
    else if (m.k === 'whale_ask') {
      later(1_000, () => send({ k: 'whale_var', id: m.id, q: m.q, value: 'demo-value-not-a-key' }));
      // And a moment later they change what it writes, and when: the one waits for your yes, the other counts at once.
      const at = Date.now();
      const next = readDef({ ...DEF, trigger: { ...DEF.trigger, at: '08:30' }, steps: DEF.steps.map((s) => (s.id === 'st-write' ? { ...s, prompt: `${(s as { prompt: string }).prompt} Add who made each change.` } : s)) });
      later(3_000, () => send({ k: 'whale_def', id: m.id, def: wireDef(next), stamps: { trigger: { at, by: mesh.peerId, was: 0 }, steps: { at, by: mesh.peerId, was: 0 } }, uses: true }));
    }
    else if (m.k === 'whale_answer' && m.yes) {
      const says = (): void => (send({ k: 'whale_here', id: m.id, n: Date.now(), state: 'here', alone: true, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC' }), later(30_000 / pace, says));
      says();
      later(1_500, () => report(m.id));
    } else if (m.k === 'whale_run') later(1_500, () => report(m.id));
  };
  mesh.on('share', onShare);
  if (offers) {
    // Said again until it is taken, as a real one is.
    const offer = (): void => {
      if (taken) return;
      mesh.sendShare(you, { f: offered, m: offers === 'clone' ? { k: 'whale_clone', id: mine, def: wireDef(CLONE), at: Date.now() } : { k: 'whale_offer', id: mine, def: wireDef(DEF), stamps: {}, at: Date.now() } });
      later(1_000, offer);
    };
    later(2_500, offer);
  }
  return () => {
    mesh.off('share', onShare);
    for (const t of timers) clearTimeout(t);
  };
}
