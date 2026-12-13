/**
 * What the demo's chats said before today (BLG-63): two fixes of flaky tests, in different chats, so
 * Ask has past work to find ("how did we fix the flaky tests?") and chats to cite. Saved as history,
 * as a real chat's is after a restart.
 */

const DAY = 86_400_000;

interface Line {
  readonly by: 'you' | 'agent';
  readonly text: string;
}

/** The webhook retry tests that failed one CI run in five (a chat in bob-api). */
export const FLAKY_WEBHOOK_TESTS: readonly Line[] = [
  { by: 'you', text: 'The webhook retry tests fail on CI about one run in five, and pass when I run them again. Find out why.' },
  {
    by: 'agent',
    text: 'The retry tests were flaky because they waited for the real backoff timers: on a slow CI machine the 2-second backoff sometimes ran past the test’s timeout. I changed them to fake timers (`vi.useFakeTimers()`) and advance the clock to each retry, so they no longer depend on the machine’s speed. 50 runs in a row pass, and the suite is 40 seconds faster.',
  },
  { by: 'you', text: 'Nice. Does the duplicate-event test have the same problem?' },
  { by: 'agent', text: 'Yes: it used the same real timer. It now uses the fake timers too, and it checks that the second event is ignored.' },
];

/** The sign-in e2e test that clicked before the page was ready (a chat in the landing project). */
export const FLAKY_E2E_TEST: readonly Line[] = [
  { by: 'you', text: 'CI keeps going red on the sign-in e2e test, but only sometimes. Can you look?' },
  {
    by: 'agent',
    text: 'The sign-in e2e test was flaky: it clicked **Sign in** before the page finished loading, so the click was sometimes lost. It now waits for the button to be enabled before it clicks, and the fixed 500 ms sleep is gone. I ran it 30 times on CI without a failure.',
  },
];

/** A chat's lines as saved history, `daysAgo` days back, a minute apart. */
export function historyOf(channel: string, lines: readonly Line[], daysAgo: number, now = Date.now()): unknown[] {
  const start = now - daysAgo * DAY;
  return lines.map((l, i) => {
    const ts = start + i * 60_000;
    const id = `demo-${channel.replace(/\W/g, '')}-${i}`;
    if (l.by === 'you') return { id, type: 'chat', channel, from: 'self', name: 'you', text: l.text, ts, byAgent: false };
    return { id, type: 'agent', channel, subagents: [], requestId: id, owner: 'self', ownerName: 'you', requesterName: 'you', requester: 'self', status: 'done', text: l.text, steps: [], ts: ts - 50_000, endTs: ts };
  });
}
