import { z } from 'zod';
import { type ControlChannel, sdkMcpCall } from '../../../mcp-apps/adapters/sdk-mcp-call.js';
import { CHROME_TOOL_PREFIX } from '../../chrome.js';
import { localChromeIds } from './chrome-local-ids.js';
import type { ChromePick, Picked } from './chrome-picks.js';

/**
 * A run's Chrome steps stay on the Chrome of the computer it runs on (BLG-1785). Claude in Chrome
 * reaches every Chrome signed in to the account, on any computer, and an account may be shared by
 * two people (BLG-1789): the only browser connected may be somebody else's. Claude Code starts each
 * turn on the browser last picked by any session (`pairedDeviceId` in ~/.claude.json), and moves by
 * itself to the only one left when its browser drops. So before each step this checks where it would
 * go: a browser that says itself, now and on this computer, that it is here, or one elsewhere that
 * the user allowed on a card in this conversation. Anything else, also what can't be checked, stops
 * the step with what to do. Beluga can't tell the user's other computer from another person's: it asks.
 */

const SERVER = 'claude-in-chrome';
const CALL_MS = 5_000;
const LIST = 'list_connected_browsers';
const SELECT = 'select_browser';
const SWITCH = 'switch_browser';
const CHOOSING: ReadonlySet<string> = new Set([LIST, SELECT, SWITCH]);
/** What Claude Code answers when a browser was chosen: other answers of switch_browser are no choice. */
const CHOSEN = /Selected browser/i;
/** What the extension says when the tab it was asked for isn't one of this session's. */
const LOST_TAB = /is not in Claude['’]s tab group for this session|Couldn['’]t determine which page this action targets/i;
/** A Chrome whose connection dropped is back within a moment. */
const BACK_MS = 2_000;
/** Lost tabs in one run before its Chrome steps stop: one may be a tab the user moved. */
const LOST_MAX = 2;

export interface ChromeBrowser {
  readonly deviceId: string;
  readonly name: string;
  /** The session's next step goes there. */
  readonly inUse: boolean;
}

export interface ChromeHereDeps {
  /** The browsers connected to the account; undefined when Claude Code can't say. */
  list(): Promise<readonly ChromeBrowser[] | undefined>;
  select(deviceId: string): Promise<void>;
  /** The Chromes running on this computer now, by their own word. */
  localIds(): Promise<readonly string[]>;
  readonly pick: ChromePick;
  /** Asks the user, on a card, to use a browser that is not on this computer. Unset: never allowed. */
  readonly askElsewhere?: (browser: string) => Promise<boolean>;
  /** Tells the user that none of their Chromes is connected here (once a run). */
  readonly onMissing?: () => void;
  /** Whose computer this is, in the words of the agent that reads it. */
  readonly computer?: string;
  /** How long a browser that is missing gets to come back. */
  readonly backMs?: number;
}

/** What a run gives its guard. */
export type ChromeHereOptions = Pick<ChromeHereDeps, 'askElsewhere' | 'onMissing' | 'computer'>;

const NOT_RUN = 'This Chrome step did not run';
const SAME_ID =
  'Claude’s tabs disappeared between two Chrome steps. If the user did not close or move them, two Chromes (often on two computers, one set up as a copy of the other) may have the same id, and then a step can go to either. Tell the user: remove the Claude extension from Chrome on one of the computers and add it again, which gives it a new id. Or close Chrome on the other computer.';

const named = (b: ChromeBrowser): string => `"${b.name}" (deviceId ${b.deviceId})`;

export class ChromeHere {
  private lost = 0;
  /** The last step waited for its browser in vain: the next one doesn't wait again. */
  private waited = false;
  /** The last check found none of the user's Chromes here. */
  private absent = false;
  private told = false;
  /** The user said no to a browser elsewhere: not asked again in this run. */
  private declined = false;
  /** The choices let through, until they are made (a deviceId, or switch_browser), and why: all were here, or the user said yes. */
  private readonly allowed = new Map<string, Picked['by']>();
  private checking: Promise<string | undefined> | undefined;

  constructor(private readonly deps: ChromeHereDeps) {}

  /** Before a Chrome step: puts the session on the right browser. → why the step can't run, if it can't. */
  before(toolName: string, input: Readonly<Record<string, unknown>> = {}): Promise<string | undefined> {
    const step = stepOf(toolName);
    if (step === LIST) return Promise.resolve(undefined); // it asks the account, no browser
    if (step === SELECT || step === SWITCH) return this.choice(step === SELECT ? String(input.deviceId ?? '') : undefined);
    if (step === 'browser_batch' && choosesInside(input)) return Promise.resolve(`${NOT_RUN}: a batch can’t choose the browser. Call ${SELECT} by itself first.`);
    return this.ready();
  }

  /** The same check for a step that waited for an answer since `before`: its browser may be gone by now. */
  again(toolName: string): Promise<string | undefined> {
    return CHOOSING.has(stepOf(toolName)) ? Promise.resolve(undefined) : this.ready();
  }

  /** After a Chrome step: keeps the user's pick, and notices lost tabs. → what to tell the agent, if anything. */
  async after(toolName: string, input: Readonly<Record<string, unknown>>, text: string, failed: boolean): Promise<string | undefined> {
    const step = stepOf(toolName);
    if (step === SELECT || step === SWITCH) return this.chosen(step === SELECT ? String(input.deviceId ?? '') : undefined, !failed && CHOSEN.test(text));
    if (!failed || !LOST_TAB.test(text)) return undefined;
    this.lost++;
    return `${SAME_ID} First call tabs_context_mcp to see the tabs there are now.`;
  }

  /** Choosing a browser: free on this computer, else the user's answer. No deviceId: whichever is clicked, on any computer. */
  private async choice(deviceId: string | undefined): Promise<string | undefined> {
    const [list, here] = await Promise.all([this.deps.list(), this.deps.localIds()]);
    if (!list) return this.unchecked();
    const wanted = deviceId === undefined ? undefined : list.find((b) => b.deviceId === deviceId);
    if (deviceId !== undefined && !wanted) return `${NOT_RUN}: no connected browser has that deviceId. Call ${LIST} to see them.`;
    const elsewhere = (wanted ? [wanted] : list).filter((b) => !here.includes(b.deviceId));
    if (elsewhere.length && !(await this.mayGoElsewhere(wanted ? `"${wanted.name}" (id ${wanted.deviceId.slice(0, 8)})` : 'the one picked on a screen shown in every connected Chrome'))) {
      return `${NOT_RUN}: that browser is not on ${this.computer}, and the user did not allow it. It may be another person’s who uses the same Claude account. Do not try to reach it another way.`;
    }
    this.allowed.set(deviceId ?? SWITCH, elsewhere.length ? 'user' : 'here');
    return undefined;
  }

  private async mayGoElsewhere(browser: string): Promise<boolean> {
    if (this.declined || !this.deps.askElsewhere) return false;
    const yes = await this.deps.askElsewhere(browser).catch(() => false);
    this.declined = !yes;
    return yes;
  }

  /** A choice was made (or not): it holds for the conversation. One that `choice` did not let through never does. */
  private async chosen(deviceId: string | undefined, made: boolean): Promise<undefined> {
    const why = this.allowed.get(deviceId ?? SWITCH);
    this.allowed.delete(deviceId ?? SWITCH);
    if (!why || !made) return undefined;
    const now = deviceId ?? (await this.deps.list())?.find((b) => b.inUse)?.deviceId;
    if (!now) return undefined;
    const here = (await this.deps.localIds()).includes(now);
    // One elsewhere that connected after a choice with no card was never allowed: the next step leaves it.
    if (here || why === 'user') this.deps.pick.set({ deviceId: now, by: here ? 'here' : 'user' });
    return undefined;
  }

  private ready(): Promise<string | undefined> {
    if (this.lost >= LOST_MAX) return Promise.resolve(`${NOT_RUN}. ${SAME_ID}`);
    // Steps asked at the same moment share one check.
    this.checking ??= this.checkTwice().finally(() => (this.checking = undefined));
    return this.checking;
  }

  private async checkTwice(): Promise<string | undefined> {
    const first = await this.check();
    if (!first || this.waited) return this.settled(first);
    await new Promise((r) => setTimeout(r, this.deps.backMs ?? BACK_MS));
    const still = await this.check();
    if (still && this.absent) this.tell();
    return this.settled(still);
  }

  private settled(said: string | undefined): string | undefined {
    this.waited = said !== undefined;
    return said;
  }

  private async check(): Promise<string | undefined> {
    this.absent = false;
    const [list, ids] = await Promise.all([this.deps.list(), this.deps.localIds()]);
    if (!list) return this.unchecked();
    const here = list.filter((b) => ids.includes(b.deviceId));
    const picked = this.deps.pick.get();
    if (picked) {
      const browser = (picked.by === 'user' ? list : here).find((b) => b.deviceId === picked.deviceId);
      return browser ? this.use(browser) : `${NOT_RUN}: the browser the user picked for this conversation is not connected. Ask the user to open Chrome there, or which browser to use instead.${this.connected(list)}`;
    }
    const target = here.find((b) => b.inUse) ?? here[0];
    return target ? this.use(target) : this.missing(list);
  }

  private async use(browser: ChromeBrowser): Promise<string | undefined> {
    if (browser.inUse) return undefined;
    await this.deps.select(browser.deviceId);
    // Its own word that it moved, not that the call came back.
    if ((await this.deps.list())?.some((b) => b.inUse && b.deviceId === browser.deviceId)) return undefined;
    return `${NOT_RUN}: Claude Code could not switch to ${named(browser)}. Try the step again. If it fails again, tell the user.`;
  }

  private missing(list: readonly ChromeBrowser[]): string {
    this.absent = true;
    return `${NOT_RUN}: no Chrome of the user’s is connected on ${this.computer}. Tell the user how to connect it: open Chrome on ${this.computer} with the Claude extension on, signed in to the Claude account that Beluga uses there. If it is open already, update the extension and restart Chrome. Then try again.${this.connected(list)}`;
  }

  private unchecked(): string {
    return `${NOT_RUN}: Beluga could not check which browser it would go to. Try it again. If it fails again, ask the user to open Chrome on ${this.computer} with the Claude extension on, and to update Claude Code.`;
  }

  private connected(list: readonly ChromeBrowser[]): string {
    if (!list.length || !this.deps.askElsewhere) return '';
    return ` Connected to the same account, and maybe another person’s: ${list.map(named).join(', ')}. Only if the user says to use one of these, call ${SELECT} with its deviceId: Beluga asks the user, and this conversation then stays on it.`;
  }

  private get computer(): string {
    return this.deps.computer ?? 'this computer';
  }

  private tell(): void {
    if (this.told) return;
    this.told = true;
    this.deps.onMissing?.();
  }
}

/** A batch with a step that chooses the browser. */
function choosesInside(input: Readonly<Record<string, unknown>>): boolean {
  const actions: readonly unknown[] = Array.isArray(input.actions) ? input.actions : [];
  return actions.some((a) => CHOOSING.has(stepOf(String((a as { name?: unknown } | null)?.name ?? ''))));
}

const stepOf = (toolName: string): string => (toolName.startsWith(CHROME_TOOL_PREFIX) ? toolName.slice(CHROME_TOOL_PREFIX.length) : toolName);

const Listed = z.array(z.object({ deviceId: z.string(), name: z.string().optional(), inUse: z.boolean().optional() }));

/** The guard for one Claude Code session, asked over its control channel. */
export function chromeHere(channel: ControlChannel, pick: ChromePick, options: ChromeHereOptions = {}): ChromeHere {
  const call = async (tool: string, args: Readonly<Record<string, unknown>>) => {
    const answer = await within(sdkMcpCall(channel, SERVER, tool, args), CALL_MS);
    return answer && !answer.isError ? answer.content.map((c) => ('text' in c && typeof c.text === 'string' ? c.text : '')) : undefined;
  };
  return new ChromeHere({
    ...options,
    pick,
    localIds: () => localChromeIds(),
    select: async (deviceId) => void (await call(SELECT, { deviceId })),
    list: async () => {
      const text = (await call(LIST, {}))?.[0];
      return text === undefined ? undefined : browsersIn(text);
    },
  });
}

function browsersIn(text: string): readonly ChromeBrowser[] | undefined {
  try {
    const parsed = Listed.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data.map((b, i) => ({ ...b, name: b.name ?? `Browser ${i + 1}`, inUse: b.inUse === true })) : undefined;
  } catch {
    return undefined;
  }
}

function within<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise((resolve) => {
    const timer = setTimeout(() => resolve(undefined), ms);
    work.then(resolve, () => resolve(undefined)).finally(() => clearTimeout(timer));
  });
}
