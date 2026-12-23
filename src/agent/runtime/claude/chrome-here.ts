import { z } from 'zod';
import { type ControlChannel, sdkMcpCall } from '../../../mcp-apps/adapters/sdk-mcp-call.js';
import { CHROME_TOOL_PREFIX } from '../../chrome.js';
import { localChromes } from './chrome-local-ids.js';
import type { ChromePick } from './chrome-picks.js';

/**
 * A run's Chrome steps stay on the Chrome of the computer it runs on (BLG-1785). Claude in Chrome
 * reaches every Chrome signed in to the account, on any computer. Claude Code starts each turn on
 * the browser last picked by any session (`pairedDeviceId` in ~/.claude.json), and moves by itself
 * to the only one left when its browser drops. So before each step this checks where it would go:
 * the browser the user picked in this conversation, else this computer's own. When neither is
 * there, the step stops with what to do; it never goes to another computer by itself.
 */

const SERVER = 'claude-in-chrome';
const CALL_MS = 5_000;
/** Steps that choose or show the browser: they run as they are. */
const CHOOSING = new Set(['list_connected_browsers', 'select_browser', 'switch_browser']);
/** What the extension says when the tab it was asked for isn't one of this session's. */
const LOST_TAB = /is not in Claude['’]s tab group for this session|Couldn['’]t determine which page this action targets/i;
/** A Chrome whose connection dropped is back within a moment. */
const BACK_MS = 2_000;
/** Lost tabs in one run before its Chrome steps stop: one may be a tab the user moved. */
const LOST_MAX = 2;
const OS_NAMES: Readonly<Partial<Record<NodeJS.Platform, string>>> = { darwin: 'macOS', win32: 'Windows', linux: 'Linux' };

export interface ChromeBrowser {
  readonly deviceId: string;
  readonly name: string;
  readonly osPlatform?: string;
  /** The session's next step goes there. */
  readonly inUse: boolean;
}

export interface ChromeHereDeps {
  /** The browsers connected to the account; undefined when Claude Code can't say. */
  list(): Promise<readonly ChromeBrowser[] | undefined>;
  /** → whether the session uses that browser now. */
  select(deviceId: string): Promise<boolean>;
  /** The Chromes of this computer: running now, or seen here before. */
  localIds(): Promise<readonly string[]>;
  readonly pick: ChromePick;
  readonly platform?: NodeJS.Platform;
  /** How long a browser that is missing gets to come back. */
  readonly backMs?: number;
}

const SAME_ID =
  'Claude’s tabs disappeared between two Chrome steps. If the user did not close or move them, two Chromes (often on two computers, one set up as a copy of the other) may have the same id, and then a step can go to either. Tell the user: remove the Claude extension from Chrome on one of the computers and add it again, which gives it a new id. Or close Chrome on the other computer.';

const named = (b: ChromeBrowser): string => `"${b.name}" (deviceId ${b.deviceId})`;
const others = (list: readonly ChromeBrowser[]): string => `Connected now: ${list.map(named).join(', ')}.`;
const ONLY_IF_ASKED = 'Only if the user says to use one of the connected browsers, call select_browser with its deviceId: this conversation then stays on it.';

export class ChromeHere {
  private lost = 0;
  /** The last step waited for its browser in vain: the next one doesn't wait again. */
  private waited = false;
  private checking: Promise<string | undefined> | undefined;

  constructor(private readonly deps: ChromeHereDeps) {}

  /** Before a Chrome step: puts the session on the right browser. → why the step can't run, if it can't. */
  before(toolName: string): Promise<string | undefined> {
    if (CHOOSING.has(stepOf(toolName))) return Promise.resolve(undefined);
    if (this.lost >= LOST_MAX) return Promise.resolve(`This Chrome step did not run. ${SAME_ID}`);
    // Steps asked at the same moment share one check.
    this.checking ??= this.checkTwice().finally(() => (this.checking = undefined));
    return this.checking;
  }

  /** After a Chrome step: keeps the user's pick, and notices lost tabs. → what to tell the agent, if anything. */
  async after(toolName: string, input: Readonly<Record<string, unknown>>, text: string, failed: boolean): Promise<string | undefined> {
    const step = stepOf(toolName);
    if (failed) {
      if (!LOST_TAB.test(text)) return undefined;
      this.lost++;
      return `${SAME_ID} First call tabs_context_mcp to see the tabs there are now.`;
    }
    if (step === 'select_browser' && typeof input.deviceId === 'string') this.deps.pick.set(input.deviceId);
    if (step === 'switch_browser') {
      const now = (await this.deps.list())?.find((b) => b.inUse);
      if (now) this.deps.pick.set(now.deviceId);
    }
    return undefined;
  }

  private async checkTwice(): Promise<string | undefined> {
    const first = await this.check();
    if (!first || this.waited) return this.settled(first);
    await new Promise((r) => setTimeout(r, this.deps.backMs ?? BACK_MS));
    return this.settled(await this.check());
  }

  private settled(said: string | undefined): string | undefined {
    this.waited = said !== undefined;
    return said;
  }

  private async check(): Promise<string | undefined> {
    const list = await this.deps.list();
    if (!list?.length) return undefined; // Claude Code says itself that no browser is connected
    const picked = this.deps.pick.get();
    if (picked) {
      const browser = list.find((b) => b.deviceId === picked);
      return browser ? this.use(browser) : `This Chrome step did not run: the browser the user picked for this conversation is not connected. Ask the user to open Chrome there, or which browser to use instead. ${others(list)} ${ONLY_IF_ASKED}`;
    }
    const ids = await this.deps.localIds();
    const here = list.filter((b) => ids.includes(b.deviceId));
    const target = here.find((b) => b.inUse) ?? here[0];
    if (target) return this.use(target);
    const elsewhere = ids.length > 0 || list.every((b) => this.otherSystem(b));
    if (elsewhere) return `This Chrome step did not run: Chrome on this computer is not connected, only Chrome on another computer. Ask the user to open Chrome here, with the Claude extension on and signed in to the same claude.ai account, then try again. ${others(list)} ${ONLY_IF_ASKED}`;
    if (list.length === 1) return undefined;
    return `This Chrome step did not run: several browsers are connected and Beluga can’t tell which one is on this computer. Ask the user which to use. Chrome may be closed here, or its Claude extension may need an update. ${others(list)} ${ONLY_IF_ASKED}`;
  }

  private async use(browser: ChromeBrowser): Promise<string | undefined> {
    if (browser.inUse || (await this.deps.select(browser.deviceId))) return undefined;
    return `This Chrome step did not run: Claude Code could not switch to ${named(browser)}. Try the step again. If it fails again, tell the user.`;
  }

  private otherSystem(b: ChromeBrowser): boolean {
    const mine = OS_NAMES[this.deps.platform ?? process.platform];
    return Boolean(b.osPlatform && mine && b.osPlatform !== mine);
  }
}

const stepOf = (toolName: string): string => toolName.slice(CHROME_TOOL_PREFIX.length);

const Listed = z.array(z.object({ deviceId: z.string(), name: z.string().optional(), osPlatform: z.string().optional(), inUse: z.boolean().optional() }));

/** The guard for one Claude Code session, asked over its control channel. */
export function chromeHere(channel: ControlChannel, pick: ChromePick): ChromeHere {
  const call = async (tool: string, args: Readonly<Record<string, unknown>>) => {
    const answer = await within(sdkMcpCall(channel, SERVER, tool, args), CALL_MS);
    return answer && !answer.isError ? answer.content.map((c) => ('text' in c && typeof c.text === 'string' ? c.text : '')) : undefined;
  };
  return new ChromeHere({
    pick,
    localIds: () => localChromes().ids(),
    select: async (deviceId) => (await call('select_browser', { deviceId })) !== undefined,
    list: async () => {
      const text = (await call('list_connected_browsers', {}))?.[0];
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
