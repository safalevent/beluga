/**
 * Which MCP Apps of the window are live (have their frame). A frame is a whole page of its server,
 * often megabytes of script and style in this window's own process, so a chat with dozens of apps
 * froze the window when it opened them all. Only apps on or near the screen open by themselves,
 * and a few at a time; the others are placeholders until you scroll to them or ask. A frame that
 * goes loses what the app held, so a live app stays until another one needs its place. Pure.
 */

/**
 * The most apps live at once in the window. Two or three fill the chat at the heights apps have
 * (up to MAX_APP_HEIGHT each), and one more is ready for where you scroll next. Each more costs
 * its page's memory and load, on the thread that draws the chat.
 */
export const MAX_LIVE_APPS = 4;

/** Where an app is: on the screen, just past its edge, or farther. */
export type Place = 'on' | 'near' | 'away';

interface App {
  /** It must not go now: it is fullscreen, or has the focus. */
  readonly held: () => boolean;
  /** It opens by itself when it comes near (else only when you ask). */
  auto: boolean;
  place: Place;
  live: boolean;
  /** You asked for it (until it is released). */
  opened: boolean;
  /** When it was last asked for, or came on or left the screen: larger is later. */
  used: number;
}

const RANK: Readonly<Record<Place, number>> = { away: 0, near: 1, on: 2 };

export class LiveApps {
  private readonly apps = new Map<string, App>();
  private readonly listeners = new Set<() => void>();
  private clock = 0;

  constructor(private readonly limit = MAX_LIVE_APPS) {}

  /** An app drawn in the window: a placeholder at first, that opens only when you ask (see setAuto). */
  add(id: string, held: () => boolean): void {
    this.apps.set(id, { held, auto: false, place: 'away', live: false, opened: false, used: 0 });
  }

  remove(id: string): void {
    this.apps.delete(id);
  }

  isLive(id: string): boolean {
    return this.apps.get(id)?.live ?? false;
  }

  /** Whether it opens by itself from now on. A live app stays live. */
  setAuto(id: string, auto: boolean): void {
    const app = this.apps.get(id);
    if (app) app.auto = auto;
  }

  /** Where it is now. Nothing opens or goes before settle(), so one look at the screen counts as one. */
  see(id: string, place: Place): void {
    const app = this.apps.get(id);
    if (!app || app.place === place) return;
    if (app.place === 'on' || place === 'on') app.used = ++this.clock;
    app.place = place;
  }

  /** You asked for it: live now, also when every other one must stay (the one way past the limit). */
  open(id: string): void {
    const app = this.apps.get(id);
    if (!app) return;
    Object.assign(app, { opened: true, live: true, place: 'on', used: ++this.clock });
    this.settle(true);
  }

  /** Its result says to close it: it goes, unless you opened it or it must not go now, and opens again only when you ask. */
  close(id: string): void {
    const app = this.apps.get(id);
    if (!app) return;
    app.auto = false;
    if (!app.live || app.opened || app.held()) return;
    release(app);
    this.settle(true);
  }

  /** Opens what came near and releases what gives way to it. */
  settle(changed = false): void {
    while (this.live().length > this.limit) {
      const last = this.nextToGo();
      if (!last) break;
      release(last);
      changed = true;
    }
    const waiting = [...this.apps.values()].filter((a) => a.auto && !a.live && a.place !== 'away').sort((a, b) => byUse(b, a));
    for (const app of waiting) {
      if (this.live().length >= this.limit) {
        // Only one farther from the screen gives way: two as near would take each other's place forever.
        const last = this.nextToGo();
        if (!last || RANK[last.place] >= RANK[app.place]) break;
        release(last);
      }
      app.live = true;
      changed = true;
    }
    if (changed) for (const tell of this.listeners) tell();
  }

  subscribe(listener: () => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  private live(): App[] {
    return [...this.apps.values()].filter((a) => a.live);
  }

  /** The live app to release first: the farthest from the screen, then the longest unused. */
  private nextToGo(): App | undefined {
    return this.live()
      .filter((a) => !(a.opened && a.place === 'on') && !a.held())
      .sort(byUse)[0];
  }
}

const byUse = (a: App, b: App): number => RANK[a.place] - RANK[b.place] || a.used - b.used;

function release(app: App): void {
  app.live = false;
  app.opened = false;
}
