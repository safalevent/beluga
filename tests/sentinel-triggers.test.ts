import { createHmac } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { type UptimeTrigger } from '../src/core/sentinel/model.js';
import { belugaEvent, remembered } from '../src/core/sentinel/triggers/beluga.js';
import { lookGitHub } from '../src/core/sentinel/triggers/github.js';
import { Triggers } from '../src/core/sentinel/triggers/index.js';
import { parseChangesets, plasticStep } from '../src/core/sentinel/triggers/plastic.js';
import { madeByBeluga, noteOwnChangesets } from '../src/workspaces/plastic.js';
import { parseSentryIssues, sentryStep } from '../src/core/sentinel/triggers/sentry.js';
import { lookStripe, moneyText } from '../src/core/sentinel/triggers/stripe.js';
import { type FetchLike, MAX_BACKOFF_MS, type TriggerEvent, startPolling } from '../src/core/sentinel/triggers/types.js';
import { uptimeStep, type UptimeCursor } from '../src/core/sentinel/triggers/uptime.js';
import { MAX_BODY, PER_MINUTE, WebhookHub, githubSignatureOk, newSecret, sameSecret, stripeSignatureOk } from '../src/core/sentinel/triggers/webhook.js';
import type { GitHubRepo } from '../src/workspaces/github.js';
import { project, setup, until } from './sentinel-fakes.js';
import { initialState } from '../src/core/store.js';

/** Sentinel's event triggers (docs/sentinel.md §1, phase 3): the pollers, the listener, the webhook server, and their coordinator. */

const MIN = 60_000;
const repo: GitHubRepo = { host: 'github.com', owner: 'acme', repo: 'bob-api', url: 'https://github.com/acme/bob-api' };
const iso = (ms: number): string => new Date(ms).toISOString();
const T0 = Date.parse('2026-10-26T09:00:00Z');

/** A JSON fetch answering by URL. */
const jsonFetch =
  (answer: (url: string) => { status?: number; body: unknown } | Error, calls: string[] = []): FetchLike =>
  async (url) => {
    calls.push(url);
    const a = answer(url);
    if (a instanceof Error) throw a;
    return { status: a.status ?? 200, text: async () => (typeof a.body === 'string' ? a.body : JSON.stringify(a.body)) };
  };

describe('the polling loop', () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  it('looks every few minutes, waits twice as long after each error (up to 30 minutes), and is back on time after a good look', async () => {
    const at: number[] = [];
    const script = ['ok', 'err', 'err', 'err', 'err', 'err', 'err', 'ok', 'ok'];
    let n = 0;
    const troubles: Array<string | undefined> = [];
    const stop = startPolling(
      { trouble: (w) => void troubles.push(w) },
      async () => {
        at.push(Date.now());
        if (script[n++] === 'err') throw new Error('HTTP 502 from GitHub');
        return undefined;
      },
      { everyMs: 2 * MIN, failing: 'GitHub didn’t answer' },
    );
    const start = Date.now();
    await vi.advanceTimersByTimeAsync(3 * 60 * MIN);
    stop();
    const gaps = at.map((t, i) => (i ? (t - at[i - 1]!) / MIN : (t - start) / MIN));
    // At once, then 2 min; errors: 4, 8, 16, 30, 30, 30; a good look: back to 2.
    expect(gaps.slice(0, 9)).toEqual([0, 2, 4, 8, 16, 30, 30, 30, 2]);
    expect(Math.max(...gaps)).toBe(MAX_BACKOFF_MS / MIN);
    // Three errors in a row say so on the page; the good look clears it.
    expect(troubles.find(Boolean)).toMatch(/^GitHub didn’t answer: HTTP 502 from GitHub\. It tries again in \d+ minutes\.$/);
    expect(troubles.at(-1)).toBeUndefined();
  });
});

describe('GitHub', () => {
  /** gh answering `gh api <path>` from a table of paths (by prefix). */
  const fakeGh = (table: Record<string, unknown>, calls: string[][] = []) => async (args: readonly string[]): Promise<string> => {
    calls.push([...args]);
    const p = args[args.length - 1]!;
    const key = Object.keys(table).find((k) => p.startsWith(k));
    if (!key) throw new Error(`gh: no fake for ${p}`);
    const v = table[key];
    if (v instanceof Error) throw v;
    return typeof v === 'string' ? v : JSON.stringify(v);
  };
  const run = (id: number, at: number, name = 'CI') => ({ id, name, head_branch: 'main', head_sha: 'abc123', run_number: id, html_url: `https://github.com/acme/bob-api/actions/runs/${id}`, event: 'push', actor: { login: 'lena' }, created_at: iso(at - MIN), updated_at: iso(at) });

  it('a failed workflow: the first look notes what’s there, a new failure fires once with its jobs, step and log tail', async () => {
    const t = { kind: 'github' as const, what: 'workflow-failed' as const };
    const runs = { workflow_runs: [run(1, T0 - 10 * MIN)] };
    const jobs = { jobs: [{ id: 77, name: 'test', conclusion: 'failure', html_url: 'https://github.com/j/77', steps: [{ name: 'Checkout', conclusion: 'success' }, { name: 'npm test', conclusion: 'failure' }] }, { id: 78, name: 'lint', conclusion: 'success', steps: [] }] };
    const table: Record<string, unknown> = { 'repos/acme/bob-api/actions/runs?': runs, 'repos/acme/bob-api/actions/runs/2/jobs': jobs, 'repos/acme/bob-api/actions/jobs/77/logs': '2026-10-26T09:01:00.0000000Z > vitest run\n2026-10-26T09:01:02.0000000Z FAIL tests/login.test.ts\n2026-10-26T09:01:02.1000000Z Expected 200, got 500\n' };
    const gh = fakeGh(table);
    const first = await lookGitHub(t, repo, undefined, gh, T0);
    expect(first.events).toEqual([]);
    expect(first.cursor).toEqual({ since: T0 - 10 * MIN, seen: ['r1'] });
    // Nothing new: nothing fires, the cursor stays.
    const same = await lookGitHub(t, repo, first.cursor, gh, T0 + 2 * MIN);
    expect(same.events).toEqual([]);
    runs.workflow_runs.unshift(run(2, T0 + 3 * MIN));
    const next = await lookGitHub(t, repo, same.cursor, gh, T0 + 4 * MIN);
    expect(next.events).toHaveLength(1);
    expect(next.events[0]!.summary).toBe('GitHub: workflow CI failed on main: test › npm test');
    expect(next.events[0]!.payload).toMatchObject({ workflow: 'CI', branch: 'main', run: 2, url: 'https://github.com/acme/bob-api/actions/runs/2', failed: [{ job: 'test', step: 'npm test', url: 'https://github.com/j/77' }], log: '> vitest run\nFAIL tests/login.test.ts\nExpected 200, got 500' });
    expect(next.cursor).toEqual({ since: T0 + 3 * MIN, seen: ['r1', 'r2'] });
    // Never twice.
    expect((await lookGitHub(t, repo, next.cursor, gh, T0 + 6 * MIN)).events).toEqual([]);
  });
});

describe('Stripe', () => {
  const event = (id: string, created: number, type: string, object: Record<string, unknown>) => ({ id, created, type, livemode: false, data: { object } });

  it('reads only new events of its kinds, sums them up without card details, and never fires twice', async () => {
    const t = { kind: 'stripe' as const, what: 'payment-failed' as const };
    const list: unknown[] = [event('evt_0', 1000, 'invoice.payment_failed', {})];
    const calls: string[] = [];
    const f = jsonFetch(() => ({ body: { data: list, has_more: false } }), calls);
    const first = await lookStripe(t, 'sk_test_x', undefined, f, T0);
    expect(first).toEqual({ events: [], cursor: { at: 1000, seen: ['evt_0'] } });
    expect(decodeURIComponent(calls[0]!)).toContain('types[]=payment_intent.payment_failed&types[]=invoice.payment_failed');
    list.unshift(
      event('evt_2', 1005, 'invoice.payment_failed', { id: 'in_1', amount_due: 1900, currency: 'eur', customer_email: 'max@acme.dev', customer: 'cus_2' }),
      event('evt_1', 1003, 'payment_intent.payment_failed', { id: 'pi_1', amount: 4200, currency: 'usd', receipt_email: 'lena@acme.dev', description: 'Pro plan', last_payment_error: { message: 'Your card was declined.' }, payment_method: { card: { last4: '4242', number: '4242424242424242' } } }),
    );
    const next = await lookStripe(t, 'sk_test_x', first.cursor, f, T0);
    expect(decodeURIComponent(calls[1]!)).toContain('created[gte]=1000');
    expect(next.events.map((e) => e.summary)).toEqual(['Stripe: payment failed, $42.00', 'Stripe: payment failed, €19.00']);
    expect(next.events[0]!.payload).toEqual({ id: 'evt_1', type: 'payment_intent.payment_failed', livemode: false, amount: 4200, currency: 'usd', amountText: '$42.00', email: 'lena@acme.dev', description: 'Pro plan', reason: 'Your card was declined.', object: 'pi_1' });
    expect(JSON.stringify(next.events)).not.toMatch(/4242/);
    expect(next.cursor).toEqual({ at: 1005, seen: ['evt_2'] });
    expect((await lookStripe(t, 'sk_test_x', next.cursor, f, T0)).events).toEqual([]);
    expect(moneyText(500, 'jpy')).toBe('¥500');
  });
});

describe('uptime', () => {
  const t: UptimeTrigger = { kind: 'uptime', url: 'https://example.com/health', minutes: 5 };
  const ok = { ok: true, status: 200, ms: 120 };
  const bad = { ok: false, status: 503, ms: 40 };

  it('goes down after two failures in a row, fires once, and says “back” once on the first good answer', () => {
    let c: UptimeCursor | undefined;
    const fired: TriggerEvent[] = [];
    const step = (check: typeof ok, at: number): void => {
      const r = uptimeStep(t, c, check, at);
      c = r.cursor;
      if (r.event) fired.push(r.event);
    };
    step(ok, T0);
    step(bad, T0 + 5 * MIN); // a blip
    step(ok, T0 + 10 * MIN);
    expect(fired).toEqual([]);
    step(bad, T0 + 15 * MIN);
    step(bad, T0 + 20 * MIN);
    step(bad, T0 + 25 * MIN);
    step({ ok: false, status: 0, ms: 10_000, error: 'no answer in 10 s' } as typeof ok, T0 + 30 * MIN);
    expect(fired.map((e) => e.summary)).toEqual(['example.com stopped answering (503)']);
    expect(fired[0]!.payload).toMatchObject({ state: 'down', status: 503, since: T0 + 15 * MIN });
    step(ok, T0 + 35 * MIN);
    step(ok, T0 + 40 * MIN);
    expect(fired.map((e) => e.summary)).toEqual(['example.com stopped answering (503)', 'example.com is back (200, 120 ms)']);
    expect(fired[1]!.payload).toMatchObject({ state: 'up', status: 200, ms: 120, since: T0 + 15 * MIN, downFor: 20 * MIN });
    expect(c).toMatchObject({ state: 'up', fails: 0 });
  });
});

describe('Sentry', () => {
  const issue = (id: string, over: Record<string, unknown> = {}) => ({ id, title: 'TypeError: cart is undefined', culprit: 'checkout', count: '3', permalink: `https://sentry.io/i/${id}`, firstSeen: iso(T0 - 60 * MIN), lastSeen: iso(T0), status: 'unresolved', ...over });
  const parse = (xs: unknown[]) => parseSentryIssues(xs);

  it('a new issue: first seen after the cursor, once', () => {
    const t = { kind: 'sentry' as const, org: 'acme', project: 'web', what: 'new-issue' as const };
    const a = sentryStep(t, parse([issue('1')]), undefined, T0);
    expect(a.events).toEqual([]);
    const b = sentryStep(t, parse([issue('2', { firstSeen: iso(T0 + MIN), title: 'RangeError: bad date', culprit: 'invoice.ts' }), issue('1')]), a.cursor, T0 + 2 * MIN);
    expect(b.events.map((e) => e.summary)).toEqual(['Sentry: RangeError in invoice.ts']);
    expect(b.events[0]!.payload).toMatchObject({ id: '2', count: 3, permalink: 'https://sentry.io/i/2', project: 'acme/web' });
    expect(sentryStep(t, parse([issue('2', { firstSeen: iso(T0 + MIN) }), issue('1')]), b.cursor, T0 + 4 * MIN).events).toEqual([]);
  });
});

describe('Plastic', () => {
  const out = (...cs: Array<[number, string, string]>): string => cs.map(([id, owner, comment]) => `${id}|#|${owner}|#|2026-11-30 10:00|#|${comment}#~#`).join('\n');

  it('reads cm find’s changesets, a comment of several lines included', () => {
    expect(parseChangesets(`${out([58, 'ada', 'Fix the login\nand the logout'], [57, 'bo', ''])}\nTotal: 2`)).toEqual([
      { id: 58, owner: 'ada', date: '2026-11-30 10:00', comment: 'Fix the login\nand the logout' },
      { id: 57, owner: 'bo', date: '2026-11-30 10:00', comment: '' },
    ]);
  });

  it('leaves out the changesets Beluga made in that repository, and still moves past them (B22-51)', () => {
    // cm 11 ends the line with the mount (lab c run).
    noteOwnChangesets('Checking in…\r\nCreated changeset cs:58@br:/main@Cloud Repositories/game@org@unity (mount:\'/\')\r\n');
    noteOwnChangesets('Created changeset cs:60@br:/main@other@local\n'); // the same number in another repository is not ours here
    // cm 11's merge-to names the branch without br: (B22-24 S4).
    noteOwnChangesets('Created changeset cs:59@/main@Cloud Repositories/game@org@unity (mount:\'/\')\n');
    const own = (id: number): boolean => madeByBeluga('Cloud Repositories/game@org@unity', id);
    const s = plasticStep('/main', parseChangesets(out([60, 'ada', 'c'], [59, 'me', 'merge'], [58, 'me', 'beluga'], [57, 'bo', 'old'])), { changeset: 57 }, own);
    expect(s.events.map((e) => (e.payload as { changeset: number }).changeset)).toEqual([60]);
    expect(s.cursor).toEqual({ changeset: 60 });
    expect(plasticStep('/main', parseChangesets(out([58, 'me', 'beluga'])), { changeset: 57 }, own)).toEqual({ events: [], cursor: { changeset: 58 } });
  });
});

describe('Beluga’s own events', () => {
  it('fires on the change only, for its project, and never for what a sentinel’s own run made', async () => {
    const s = setup({ triggers: { warmupMs: 0 } });
    const { store, sentinels } = s;
    store.dispatch({ type: 'projects', projects: [{ ...project('api', 'bob-api'), workspaces: [{ id: 'w9', name: 'fast-checkout', kind: 'worktree', path: '/code/bob-api/w9', branch: 'fast', projectId: 'api' } as never, { id: 'w5', name: 'sentinel/fix', kind: 'worktree', path: '/x', branch: 'sentinel/fix', projectId: 'api' } as never] }, project('land', 'landing')] });
    const watcher = sentinels.create({ name: 'Review new pull requests', projectId: 'api', trigger: { kind: 'beluga', what: 'pr-opened', projectId: 'api' }, steps: [{ kind: 'notify', name: 'Tell me', phone: false }] });
    sentinels.pause(watcher.id, false);
    const runs = () => store.getState().sentinel.runs.filter((r) => r.sentinelId === watcher.id);
    const pr = (n: number, state: 'OPEN' | 'MERGED' = 'OPEN') => ({ number: n, url: `https://github.com/acme/bob-api/pull/${n}`, state, title: `PR ${n}`, draft: false, checks: 'pending' as const });
    store.dispatch({ type: 'pr', id: 'w9', pr: pr(60) });
    await until(() => runs().length === 1);
    expect(runs()[0]).toMatchObject({ by: 'event', trigger: { kind: 'beluga', summary: 'Beluga: pull request #60 opened: PR 60' } });
    // The same pull request again (its checks moved): not news.
    store.dispatch({ type: 'pr', id: 'w9', pr: { ...pr(60), checks: 'passing' } });
    // The sentinel's own run made w5: its pull request never starts it again.
    sentinels.addHistory(watcher.id, { by: 'event', trigger: { kind: 'beluga', summary: 'x' }, state: 'done', startedAt: Date.now(), endedAt: Date.now(), headline: 'x', steps: [], tasks: [], worktreeId: 'w5' });
    store.dispatch({ type: 'pr', id: 'w5', pr: pr(61) });
    await new Promise((r) => setTimeout(r, 30));
    expect(runs().filter((r) => r.headline !== 'x')).toHaveLength(1);
    sentinels.stopAll();
  });

  it('the guard knows a turn that a message from the sentinel’s run started, also through other chats', () => {
    const ME = 'me-me-me-me-me-me-me-me-me-me-me0';
    const st = initialState('room');
    const card = (requestId: string, channel: string, origin?: Record<string, unknown>) => ({ type: 'agent', id: requestId, requestId, owner: ME, channel, ...(origin ? { origin: { title: 'x', agent: { runtime: 'claude', label: 'Claude' }, hop: 1, messageId: requestId, ...origin } } : {}) });
    const state = {
      ...st,
      projects: [{ ...project('api', 'bob-api'), workspaces: ['w1', 'w2'].map((id) => ({ id, name: id, kind: 'worktree', path: `/${id}`, projectId: 'api' })) }],
      sentinel: { ...st.sentinel, items: [{ id: 'sn1', name: 'Check tests' }], runs: [{ id: 'run1', sentinelId: 'sn1', steps: [], channel: 'ws:run-chat' }] },
      log: [
        card('yours', 'ws:w1'),
        card('direct', 'ws:w1', { ref: `${ME}/ws:run-chat`, chainId: 'c1' }),
        card('second', 'ws:w2', { ref: `${ME}/ws:w1`, chainId: 'c1', hop: 2 }),
        card('woken', 'ws:w1', { ref: `${ME}/sentinel:sn1`, chainId: 'sentinel:sn1:run1', sentinel: { id: 'sn1', name: 'Check tests', run: 'run1' } }),
        card('after-woken', 'ws:w2', { ref: `${ME}/ws:w1`, chainId: 'sentinel:sn1:run1', hop: 2 }),
        card('other-chat', 'ws:w2', { ref: `${ME}/ws:w1`, chainId: 'c2' }),
        card('friend', 'ws:w2', { ref: 'friend-friend-friend-friend-frie/ws:run-chat', chainId: 'c3' }),
      ],
    } as unknown as ReturnType<typeof initialState>;
    const from = (requestId: string, channel: string) =>
      belugaEvent({ kind: 'beluga', what: 'claude-finished' }, { type: 'agent_event', owner: ME, requestId, requester: ME, event: 'done', text: 'Done.', ts: 1, channel }, state, remembered(state), ME)!.from;
    const run = { sentinelId: 'sn1', runId: 'run1' };
    expect(from('direct', 'ws:w1')).toEqual(run);
    expect(from('second', 'ws:w2')).toEqual(run);
    expect(from('woken', 'ws:w1')).toEqual(run);
    expect(from('after-woken', 'ws:w2')).toEqual(run);
    // Your own turn, a message between your other chats, and a friend's chat with the same id are news.
    for (const [id, channel] of [['yours', 'ws:w1'], ['other-chat', 'ws:w2'], ['friend', 'ws:w2']] as const) expect(from(id, channel), id).toBeUndefined();
  });
});

// ------------------------------------------------------------------ webhooks

interface Answer {
  readonly status?: number;
  readonly text?: string;
  readonly error?: string;
}

function post(port: number, pathname: string, body: string | Buffer, headers: Record<string, string> = {}, method = 'POST', chunked = false): Promise<Answer> {
  return new Promise((resolve) => {
    const data = typeof body === 'string' ? Buffer.from(body) : body;
    const req = http.request({ host: '127.0.0.1', port, path: pathname, method, headers: { 'Content-Type': 'application/json', ...(chunked ? {} : { 'Content-Length': String(data.length) }), ...headers } }, (res) => {
      let text = '';
      res.on('data', (c: Buffer) => (text += c.toString()));
      res.on('end', () => resolve({ status: res.statusCode ?? 0, text }));
    });
    req.on('error', (err) => resolve({ error: err.message }));
    if (chunked) {
      // In pieces, without saying how long: the server counts as it reads.
      const piece = 64 * 1024;
      for (let i = 0; i < data.length; i += piece) req.write(data.subarray(i, i + piece));
      req.end();
    } else req.end(data);
  });
}

describe('the webhook server', () => {
  const secret = newSecret();
  const signingSecret = newSecret();
  const stripeSecret = 'whsec_test_123';
  let hub: WebhookHub;
  let fired: Array<[string, TriggerEvent]>;
  let states: Array<{ ready: boolean; url?: string }>;
  let signature: 'github' | 'stripe' | undefined;
  let now = Date.now();
  let port = 0;

  beforeEach(async () => {
    fired = [];
    states = [];
    signature = undefined;
    now = Date.now();
    hub = new WebhookHub({
      hook: (id) => (id === 'sn_hook' ? { secret, signingSecret, ...(signature ? { signature } : {}), stripeSecret } : undefined),
      fire: (id, e) => void fired.push([id, e]),
      onState: (st) => void states.push(st),
      tunnel: async () => ({ url: 'https://quiet-harbor.trycloudflare.com/', close: () => undefined }),
      now: () => now,
    });
    hub.add('sn_hook');
    await until(() => hub.localPort() > 0 && hub.base() !== undefined);
    port = hub.localPort();
  });
  afterEach(() => hub.close());

  it('takes a post with the right secret, and 404s everything else without saying back what was sent', async () => {
    const good = await post(port, `/hook/sn_hook/${secret}`, '{"action":"opened","marker":"SECRET-BODY"}', { 'X-GitHub-Event': 'issues' });
    expect(good).toEqual({ status: 202, text: 'Accepted\n' });
    expect(fired).toHaveLength(1);
    expect(fired[0]![1]).toMatchObject({ summary: 'Webhook from GitHub: issues (opened)', payload: { event: 'issues', headers: { 'x-github-event': 'issues' }, body: { action: 'opened', marker: 'SECRET-BODY' } } });
    const tries = [
      post(port, `/hook/sn_hook/${'0'.repeat(64)}`, '{"marker":"SECRET-BODY"}'),
      post(port, `/hook/sn_hook/${secret.slice(0, 63)}`, 'x'),
      post(port, `/hook/sn_other/${secret}`, 'x'),
      post(port, `/hook/sn_hook/${secret}`, '', {}, 'GET'),
      post(port, '/', 'x'),
      post(port, `/hook/sn_hook/${secret}/more`, 'x'),
    ];
    for (const a of await Promise.all(tries)) {
      expect(a).toEqual({ status: 404, text: 'Not found\n' });
    }
    expect(fired).toHaveLength(1);
  });

  it('checks GitHub’s signature when asked, with the signing secret (never the URL’s): valid, wrong, missing', async () => {
    signature = 'github';
    const body = '{"ref":"refs/heads/main"}';
    const sig = `sha256=${createHmac('sha256', signingSecret).update(body).digest('hex')}`;
    // Signed with the URL's secret: refused (anyone who has the URL has that one).
    const withUrlSecret = `sha256=${createHmac('sha256', secret).update(body).digest('hex')}`;
    expect((await post(port, `/hook/sn_hook/${secret}`, body, { 'X-Hub-Signature-256': withUrlSecret, 'X-GitHub-Event': 'push' })).status).toBe(401);
    expect((await post(port, `/hook/sn_hook/${secret}`, body, { 'X-Hub-Signature-256': sig, 'X-GitHub-Event': 'push' })).status).toBe(202);
    expect(fired[0]![1].summary).toBe('Webhook from GitHub: push');
    expect((await post(port, `/hook/sn_hook/${secret}`, body, { 'X-Hub-Signature-256': `sha256=${'0'.repeat(64)}` })).status).toBe(401);
    expect((await post(port, `/hook/sn_hook/${secret}`, `${body} `, { 'X-Hub-Signature-256': sig })).status).toBe(401);
    expect((await post(port, `/hook/sn_hook/${secret}`, body)).status).toBe(401);
    expect(fired).toHaveLength(1);
    expect(githubSignatureOk(Buffer.from(body), sig, signingSecret)).toBe(true);
  });

  it('checks Stripe’s signature when asked: valid, wrong, stale', async () => {
    signature = 'stripe';
    const body = '{"id":"evt_1","type":"invoice.paid"}';
    const signed = (t: number, key = stripeSecret) => `t=${t},v1=${createHmac('sha256', key).update(`${t}.${body}`).digest('hex')}`;
    const t = Math.floor(now / 1000);
    expect((await post(port, `/hook/sn_hook/${secret}`, body, { 'Stripe-Signature': signed(t) })).status).toBe(202);
    expect(fired[0]![1].summary).toBe('Webhook from Stripe: invoice.paid');
    expect((await post(port, `/hook/sn_hook/${secret}`, body, { 'Stripe-Signature': signed(t, 'whsec_other') })).status).toBe(401);
    expect((await post(port, `/hook/sn_hook/${secret}`, body, { 'Stripe-Signature': signed(t - 6 * 60) })).status).toBe(401);
    expect(stripeSignatureOk(Buffer.from(body), signed(t - 4 * 60), stripeSecret, now)).toBe(true);
    expect(stripeSignatureOk(Buffer.from(body), `t=${t}`, stripeSecret, now)).toBe(false);
    expect(fired).toHaveLength(1);
  });

  it('refuses bodies over 1 MB, said or not, and more than 60 posts a minute', async () => {
    const big = Buffer.alloc(MAX_BODY + 1, 'a');
    const said = await post(port, `/hook/sn_hook/${secret}`, big);
    expect(said.status === 413 || Boolean(said.error)).toBe(true);
    const unsaid = await post(port, `/hook/sn_hook/${secret}`, big, {}, 'POST', true);
    expect(unsaid.status === 413 || Boolean(unsaid.error)).toBe(true);
    expect(fired).toHaveLength(0);
    expect((await post(port, `/hook/sn_hook/${secret}`, Buffer.alloc(MAX_BODY, 'a'))).status).toBe(202);
    for (let i = 0; i < PER_MINUTE - 3; i++) await post(port, `/hook/sn_hook/${secret}`, '{}');
    const over = await post(port, `/hook/sn_hook/${secret}`, '{}');
    expect(over).toEqual({ status: 429, text: 'Too many posts: at most 60 a minute\n' });
    now += 61_000;
    expect((await post(port, `/hook/sn_hook/${secret}`, '{}')).status).toBe(202);
  });

  it('compares secrets in constant time, any lengths', () => {
    expect(sameSecret(secret, secret)).toBe(true);
    expect(sameSecret(secret, `${secret}0`)).toBe(false);
    expect(sameSecret('', secret)).toBe(false);
    expect(newSecret()).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe('webhook sentinels: the URL and the secret', () => {
  let dir: string;
  beforeEach(() => void (dir = mkdtempSync(path.join(os.tmpdir(), 'sentinel-hooks-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('secrets from the start (the URL’s, and a separate one GitHub signs with), in the file only; the URL while it’s on; Rotate Secret makes both new', async () => {
    const s = setup({ dir, saveDelayMs: 0, triggers: { tunnel: async () => ({ url: 'https://quiet-harbor.trycloudflare.com', close: () => undefined }) } });
    const hook = s.sentinels.create({ name: 'GitHub pushes', trigger: { kind: 'webhook', signature: 'github' }, steps: [{ kind: 'notify', name: 'Tell me', phone: false }] });
    // Paused: no tunnel for it yet (the signing secret is there to copy already).
    expect(s.sentinels.webhookUrl(hook.id)).toEqual({ why: 'It’s paused: posts to its URL are refused until you turn it on', signingSecret: expect.stringMatching(/^[0-9a-f]{64}$/) });
    s.sentinels.pause(hook.id, false);
    await until(() => s.store.getState().sentinel.webhook?.ready === true);
    const { url, signingSecret } = s.sentinels.webhookUrl(hook.id);
    expect(url).toMatch(new RegExp(`^https://quiet-harbor\\.trycloudflare\\.com/hook/${hook.id}/[0-9a-f]{64}$`));
    const secret = url!.split('/').at(-1)!;
    expect(signingSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(signingSecret).not.toBe(secret);
    await new Promise((r) => setTimeout(r, 10));
    const file = JSON.parse(readFileSync(path.join(dir, 'sentinel.json'), 'utf8'));
    expect(file.secrets[hook.id]).toBe(secret);
    expect(file.signingSecrets[hook.id]).toBe(signingSecret);
    // Never in the state.
    expect(JSON.stringify(s.store.getState().sentinel)).not.toContain(secret);
    expect(JSON.stringify(s.store.getState().sentinel)).not.toContain(signingSecret);
    const rotated = s.sentinels.rotateSecret(hook.id);
    expect(rotated.url).not.toContain(secret);
    expect(rotated.url).toMatch(/\/[0-9a-f]{64}$/);
    expect(rotated.signingSecret).toMatch(/^[0-9a-f]{64}$/);
    expect(rotated.signingSecret).not.toBe(signingSecret);
    // A post with the old secret is refused; the new one is taken.
    const port = (s.sentinels as unknown as { triggers: Triggers }).triggers.webhooks.localPort();
    expect((await post(port, `/hook/${hook.id}/${secret}`, '{}')).status).toBe(404);
    expect((await post(port, new URL(rotated.url!).pathname, '{}')).status).toBe(401);
    const body = '{"zen":"Keep it simple"}';
    // Signed with the URL's secret: refused; with the signing secret: taken.
    const byUrl = `sha256=${createHmac('sha256', rotated.url!.split('/').at(-1)!).update(body).digest('hex')}`;
    expect((await post(port, new URL(rotated.url!).pathname, body, { 'X-Hub-Signature-256': byUrl, 'X-GitHub-Event': 'ping' })).status).toBe(401);
    const sig = `sha256=${createHmac('sha256', rotated.signingSecret!).update(body).digest('hex')}`;
    expect((await post(port, new URL(rotated.url!).pathname, body, { 'X-Hub-Signature-256': sig, 'X-GitHub-Event': 'ping' })).status).toBe(202);
    expect(() => s.sentinels.webhookUrl(s.sentinels.create({ name: 'Clock', trigger: { kind: 'manual' } }).id)).toThrow('doesn’t start from a webhook');
    // Paused again: the server closes with its last webhook sentinel.
    s.sentinels.pause(hook.id, true);
    expect(s.store.getState().sentinel.webhook).toEqual({ ready: false });
    s.sentinels.stopAll();
  });
});

// ------------------------------------------------------------------ the review's fixes (BLG-239)

describe('the review’s fixes', () => {
  let dir: string;
  beforeEach(() => void (dir = mkdtempSync(path.join(os.tmpdir(), 'sentinel-fixes-'))));
  afterEach(() => rmSync(dir, { recursive: true, force: true }));

  it('the loop guard holds after the runs ended: A starts B, B’s pull request merges later, A doesn’t start B again', async () => {
    const s = setup({ triggers: { warmupMs: 0 } });
    const b = s.sentinels.create({ name: 'B', trigger: { kind: 'manual' }, steps: [{ kind: 'notify', name: 'Tell me', phone: false }] });
    const a = s.sentinels.create({ name: 'A', trigger: { kind: 'beluga', what: 'pr-merged' }, steps: [{ kind: 'trigger', name: 'Run B', sentinelId: b.id }] });
    s.sentinels.pause(a.id, false);
    s.sentinels.pause(b.id, false);
    const runs = (id: string) => s.store.getState().sentinel.runs.filter((r) => r.sentinelId === id);
    s.sentinels.start(a.id, 'you');
    await until(() => runs(b.id).length === 1 && runs(b.id)[0]!.state === 'done' && runs(a.id)[0]!.state === 'done');
    const bRun = runs(b.id)[0]!;
    expect(bRun.chain).toEqual([a.id]);
    // Both ended; then B's pull request merges (an event from B's run).
    (s.sentinels as unknown as { fireEvent: (id: string, e: TriggerEvent) => void }).fireEvent(a.id, { summary: 'Beluga: pull request #9 merged: B’s fix', from: { sentinelId: b.id, runId: bRun.id } });
    await new Promise((r) => setTimeout(r, 30));
    expect(runs(a.id)).toHaveLength(1);
    expect(runs(b.id)).toHaveLength(1);
    s.sentinels.stopAll();
  });

  it('Stripe: more than 100 events between looks are read page by page, none lost, oldest first', async () => {
    const all = Array.from({ length: 250 }, (_, i) => ({ id: `evt_${i + 1}`, type: 'invoice.payment_failed', created: 2000 + i, livemode: false, data: { object: { amount_due: 100, currency: 'usd' } } })).reverse();
    const calls: string[] = [];
    const fetchFn = jsonFetch((url) => {
      const q = new URL(url).searchParams;
      const after = q.get('starting_after');
      const from = after ? all.findIndex((e) => e.id === after) + 1 : 0;
      const page = all.filter((e) => e.created >= Number(q.get('created[gte]') ?? 0)).slice(0, all.length).slice(from, from + Number(q.get('limit')));
      return { body: { data: page, has_more: from + page.length < all.length } };
    }, calls);
    const t = { kind: 'stripe' as const, what: 'payment-failed' as const };
    const r = await lookStripe(t, 'rk_test', { at: 2000, seen: [] }, fetchFn, 0, 'https://stripe.test');
    expect(calls).toHaveLength(3);
    expect(calls[1]).toContain('starting_after=evt_151');
    expect(r.events).toHaveLength(250);
    expect(r.events[0]!.payload).toMatchObject({ id: 'evt_1' });
    expect(r.events.at(-1)!.payload).toMatchObject({ id: 'evt_250' });
    expect(r.cursor).toEqual({ at: 2249, seen: ['evt_250'] });
  });

  it('a webhook made before the signing secret was apart keeps signing with its URL’s secret until Rotate', async () => {
    const tunnel = async () => ({ url: 'https://h.trycloudflare.com', close: () => undefined });
    const s1 = setup({ dir, saveDelayMs: 0, triggers: { tunnel } });
    const hook = s1.sentinels.create({ name: 'Old hook', trigger: { kind: 'webhook', signature: 'github' } });
    s1.sentinels.stopAll();
    const file = path.join(dir, 'sentinel.json');
    const saved = JSON.parse(readFileSync(file, 'utf8'));
    delete saved.signingSecrets;
    writeFileSync(file, JSON.stringify(saved));
    const s2 = setup({ dir, saveDelayMs: 0, triggers: { tunnel } });
    expect(s2.sentinels.webhookUrl(hook.id).signingSecret).toBe(saved.secrets[hook.id]);
    expect(s2.sentinels.rotateSecret(hook.id).signingSecret).not.toBe(saved.secrets[hook.id]);
    s2.sentinels.stopAll();
  });
});
