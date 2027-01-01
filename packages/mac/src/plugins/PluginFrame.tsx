import { useContext, useEffect, useId, useMemo, useRef, useState } from 'react';
import { type AppState } from '@beluga/core/store.js';
import type { PluginView } from '@beluga/plugins/model.js';
import { useActions } from '../lib/actions.js';
import { FrameContext } from '../layout/frame.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { getPrefs } from '../lib/prefs.js';
import { sameDeep } from '../lib/stable.js';
import { callsFor, snapshotOf } from './calls.js';
import { onThemeChange, themeNow } from './theme.js';
import { type ChatSpot, MAX_CHATS, type OpenMenu, PageParts, readChat, readMenu, readQuestion } from './page-parts.js';
import { keyFromPage } from './page-keys.js';
import { copyPage, dropsInto, pageDictation, savePage, talkKeys, type VoiceSpot } from './page-powers.js';
import { PageVoice } from './PageVoice.js';
import { onStored } from './stored.js';
import { readToolbar, setToolbar } from './toolbar.js';
import { onCommand, takeCommand } from './commands.js';
import { onMayReload } from './may-reload.js';
import s from './plugins.module.css';

/**
 * One page of a plugin, in a frame with an origin of its own: it can't reach the window, its
 * storage or its token. It asks over postMessage, and calls.ts answers what it may have.
 */

interface PluginFrameProps {
  readonly plugin: PluginView;
  /** Its file, as the manifest names it. */
  readonly page?: string;
  /** Or the address one of its programs serves: a page of its own origin, which has "beluga" once it loads the script in $BELUGA_PAGE_JS. */
  readonly url?: string;
  readonly title: string;
  /** What the page is told of where it is. */
  readonly screen?: string;
  readonly projectId?: string;
  /** A page in the sidebar says how tall it is (`beluga.resize`). */
  readonly onHeight?: (height: number) => void;
  /** Nobody sees it (the manifest's `background`). */
  readonly hidden?: boolean;
}

/** How often a page that watches your projects and chats is told of a change, at most. */
const STATE_MS = 400;

export function PluginFrame({ plugin, page, url, title, screen, projectId, onHeight, hidden }: PluginFrameProps) {
  const { home, ui: paneUi } = useBeluga();
  const ui = paneUi.windowStore;
  const actions = useActions();
  const frame = useRef<HTMLIFrameElement>(null);
  const [shown, setShown] = useState(false);
  // Beluga's own parts over the page (page-parts.tsx).
  /** The box of the page you speak into. */
  const [voice, setVoice] = useState<VoiceSpot | undefined>();
  const [chats, setChats] = useState<readonly ChatSpot[]>([]);
  const [menu, setMenu] = useState<OpenMenu>();
  const openMenu = useRef<OpenMenu | undefined>(undefined);
  const tellChat = useRef<(key: string, event: string, data: string) => void>(() => undefined);
  const me = useId();
  const calls = useMemo(() => callsFor({ client: home, actions, plugin: plugin.id, me, ...(hidden ? { hidden } : {}) }), [home, actions, plugin.id, me, hidden]);
  const place = useRef<{ screen?: string | undefined; projectId?: string | undefined; onHeight?: ((height: number) => void) | undefined; corner?: { width: number; height: number } | undefined }>({});
  // Told again without loading the page again: another project picked, the theme changed.
  const tell = useRef<(event: 'hello' | 'context') => void>(() => undefined);
  const src = url ?? `${plugin.base}${page}`;
  // A page of the plugin's folder has no origin of its own ("null"), so none can be named: what is sent goes to its own frame.
  const target = url ? new URL(url).origin : '*';
  const corner = useContext(FrameContext).corner;
  place.current = { screen, projectId, onHeight, corner };

  useEffect(() => {
    let watching = false;
    /** The projects this page said you are in (beluga.team.here). */
    const isHere = new Set<string>();
    /** The page wants to be asked before an update loads it again (beluga.beforeReload), and what it was asked. */
    let offReload: (() => void) | undefined;
    const reloadAsks = new Map<number, (why: string) => void>();
    let asked = 0;
    const askPage = (): Promise<string> =>
      new Promise((resolve) => {
        reloadAsks.set(++asked, resolve);
        post({ event: 'mayReload', data: asked });
      });
    let ready = false;
    let sent: unknown;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const post = (message: object): void => frame.current?.contentWindow?.postMessage({ beluga: 1, ...message }, target);
    tell.current = (event) => {
      if (event === 'context' && !ready) return;
      const state = home.store.getState();
      const project = state.projects.find((p) => p.id === place.current.projectId);
      post({
        event,
        data: {
          plugin: { id: plugin.id, name: plugin.name, version: plugin.manifest?.version },
          ...(place.current.screen ? { screen: place.current.screen } : {}),
          ...(project ? { project: { id: project.id, name: project.name, ...(plugin.abilities.includes('read') ? { root: project.root } : {}) } } : {}),
          theme: themeNow(),
          talk: talkKeys(getPrefs().voiceShortcut),
          // The room the sidebar's bottom card takes, on a screen that goes around it.
          ...(place.current.corner ? { corner: place.current.corner } : {}),
        },
      });
    };
    const focus = (): void => frame.current?.focus({ preventScroll: true });
    const sendHeld = (): void => {
      const waits = ready ? takeCommand(plugin.id, place.current.screen) : undefined;
      if (!waits) return;
      setTimeout(() => {
        focus();
        post(waits);
      });
    };
    tellChat.current = (key, event, data) => post({ event: 'chat', data: { key, event, data } });
    const dictation = pageDictation(
      (data) => post({ event: 'dictation', data }),
      () => (place.current.screen && frame.current ? { width: frame.current.clientWidth, height: frame.current.clientHeight } : undefined),
      setVoice,
    );
    const powers: Readonly<Record<string, (...args: readonly unknown[]) => unknown>> = {
      save: (name, contents, base64) => savePage(name, contents, base64),
      copy: (text) => copyPage(text),
      dictate: (what, spot) => dictation.run(what, spot),
    };
    const parts: Readonly<Record<string, (...args: readonly unknown[]) => unknown>> = {
      'chat.put': (key, spec) => {
        const next = readChat(spec);
        calls.mayShowChat!(Boolean(next.note));
        const k = String(key);
        setChats((all) => {
          const was = all.find((c) => c.key === k);
          if (!was && all.length >= MAX_CHATS) return all;
          const rect = next.rect ?? was?.rect;
          const spot: ChatSpot = { ...next, key: k, ...(rect ? { rect } : {}), ...(was?.write ? { write: was.write } : {}) };
          return was ? all.map((c) => (c === was ? spot : c)) : [...all, spot];
        });
      },
      'chat.drop': (key) => setChats((all) => all.filter((c) => c.key !== key)),
      'chat.write': (key, text) => setChats((all) => all.map((c) => (c.key === key ? { ...c, write: { n: (c.write?.n ?? 0) + 1, text: String(text).slice(0, 20_000) } } : c))),
      // The keyboard goes to its box: only for a plugin with all your trust, or a page could take the words you write in it.
      'chat.focus': () => {
        calls.mayShowChat!(true);
        document.dispatchEvent(new CustomEvent('beluga:focus-composer'));
      },
      menu: (items, at) => {
        const asked = readMenu(items, at);
        openMenu.current?.done(undefined);
        return new Promise((resolve) => {
          const next: OpenMenu = {
            ...asked,
            done: (id) => {
              if (openMenu.current !== next) return;
              openMenu.current = undefined;
              setMenu(undefined);
              setTimeout(() => {
                focus();
                resolve(id);
              });
            },
          };
          openMenu.current = next;
          setMenu(next);
        });
      },
      confirm: (question) => calls.confirm!(readQuestion(question)),
    };
    const onMessage = (e: MessageEvent): void => {
      if (!frame.current || e.source !== frame.current.contentWindow || (url && e.origin !== target)) return;
      const m = e.data as { beluga?: unknown; id?: unknown; method?: unknown; args?: unknown } | null;
      if (m?.beluga !== 1 || typeof m.method !== 'string') return;
      const args = Array.isArray(m.args) ? (m.args as unknown[]) : [];
      if (m.method === 'mayReload') {
        reloadAsks.get(Number(args[0]))?.(String(args[1] ?? ''));
        return void reloadAsks.delete(Number(args[0]));
      }
      if (m.method === 'hello') {
        // Another document in the frame: what the one before asked for went with it.
        offReload?.();
        offReload = undefined;
        ready = true;
        tell.current('hello');
        setShown(true);
        if (!place.current.screen) return;
        // A page in the center has the keys, unless you are writing somewhere.
        if (document.activeElement === document.body || document.activeElement?.closest('[data-place]')) focus();
        return sendHeld();
      }
      if (m.method === 'key') return keyFromPage(args[0], home, ui, actions);
      const answer = (o: object): void => (typeof m.id === 'number' ? post({ id: m.id, ...o }) : undefined);
      const run = async (): Promise<unknown> => {
        if (m.method === 'beforeReload') {
          offReload?.();
          offReload = args[0] === true ? onMayReload(plugin.id, askPage) : undefined;
          return undefined;
        }
        if (m.method === 'resize') return place.current.onHeight?.(Number(args[0]) || 0);
        if (m.method === 'toolbar') {
          if (!place.current.screen) throw new Error('Only the page of a screen has the toolbar');
          return setToolbar(plugin.id, place.current.screen, {
            ...readToolbar(args[0]),
            // After the menu it came from has given the focus back: the page has the keys, and then hears it, so a field it opens keeps them.
            pick: (id) =>
              void setTimeout(() => {
                focus();
                post({ event: 'toolbar', data: id });
              }),
          });
        }
        if (m.method === 'state.watch') {
          sent = await calls.state!();
          watching = true;
          return undefined;
        }
        const power = hidden || !Object.hasOwn(powers, m.method as string) ? undefined : powers[m.method as string];
        if (power) return power(...args);
        const part = parts[m.method as string];
        if (part) {
          if (!place.current.screen) throw new Error(`Only the page of a screen can use ${String(m.method)}`);
          return part(...args);
        }
        if (m.method === 'team' && args[0] === 'here' && typeof args[2] === 'string') isHere.add(args[2]);
        const call = Object.hasOwn(calls, m.method as string) ? calls[m.method as string] : undefined;
        if (!call) throw new Error(`Beluga has no ${String(m.method)}`);
        return call(...args);
      };
      run().then(
        (result) => answer({ ok: true, result: result === undefined ? null : plain(result) }),
        (err: unknown) => answer({ ok: false, error: err instanceof Error ? err.message : String(err) }),
      );
    };
    const sendState = (): void => {
      timer = undefined;
      const next = snapshotOf(home.store.getState() as AppState);
      if (sameDeep(next, sent)) return;
      sent = next;
      post({ event: 'state', data: next });
    };
    window.addEventListener('message', onMessage);
    // A click in a page is none the window hears: it only loses the keyboard. An open menu goes then, as with any click beside it.
    const closeMenu = (): void => openMenu.current?.done(undefined);
    window.addEventListener('blur', closeMenu);
    const offStore = home.store.subscribe(() => {
      if (watching) timer ??= setTimeout(sendState, STATE_MS);
    });
    const offTheme = onThemeChange(() => tell.current('context'));
    const offCommand = onCommand(plugin.id, (command, of) => (of ? sendHeld() : post({ event: 'command', data: command })));
    const offStored = onStored(plugin.id, me, (key) => post({ event: 'storage', data: { key } }));
    // What its team's data does, whoever did it: another page, a program, a teammate. A page about one project hears only that one's.
    const offTeam = home.onIntent((i) => {
      if (i.type !== 'plugin_event' || i.event.plugin !== plugin.id || i.event.via === me) return;
      const mine = place.current.projectId;
      if (mine && i.event.project !== mine) return;
      post({ event: i.event.kind, data: { ...(typeof i.event.data === 'object' ? i.event.data : {}), project: i.event.project } });
    });
    const offDrops = hidden ? () => undefined : dropsInto(home, () => frame.current, (data) => post({ event: 'files', data }), (why) => toast(home, why, 'warn'));
    const screenThen = place.current.screen;
    return () => {
      clearTimeout(timer);
      offReload?.();
      window.removeEventListener('message', onMessage);
      offStore();
      offTheme();
      offCommand();
      offStored();
      offDrops();
      offTeam();
      // It said where you are: you aren't there any more.
      for (const project of isHere) void home.api.plugins.team(plugin.id, project, 'here', [], me).catch(() => undefined);
      dictation.close();
      if (screenThen) setToolbar(plugin.id, screenThen, undefined);
      setChats([]);
      openMenu.current?.done(undefined);
      window.removeEventListener('blur', closeMenu);
    };
  }, [home, calls, src, target]);

  useEffect(() => tell.current('context'), [screen, projectId, corner?.width, corner?.height]);

  const frameEl = (
    <iframe
      // A reload has another address: a new page, not the old one's leftovers.
      key={src}
      ref={frame}
      className={hidden ? s.background : s.frame}
      data-ready={shown || Boolean(url) || undefined}
      src={src}
      title={title}
      // Its program's page keeps its own origin (another one than the window's) and so its storage.
      sandbox={url ? 'allow-scripts allow-same-origin allow-forms allow-downloads allow-modals' : 'allow-scripts allow-forms allow-downloads'}
      allow={url ? 'clipboard-write; microphone' : 'clipboard-write'}
      referrerPolicy="no-referrer"
      {...(hidden ? { 'aria-hidden': true, tabIndex: -1 } : {})}
    />
  );
  if (!screen) return frameEl;
  return (
    <>
      {frameEl}
      {voice ? <PageVoice spot={voice} /> : null}
      <PageParts chats={chats} menu={menu} projectId={projectId} tell={(key, event, data) => tellChat.current(key, event, data)} written={(key) => setChats((all) => all.map((c) => (c.key === key && c.write ? { ...c, write: { n: c.write.n, text: '' } } : c)))} />
    </>
  );
}

/** What crosses to a page is plain data. */
const plain = (v: unknown): unknown => JSON.parse(JSON.stringify(v)) as unknown;
