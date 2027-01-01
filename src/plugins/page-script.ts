/**
 * `beluga.js`: what every page of a plugin has as `window.beluga` (docs/plugins.md, "The page API").
 * Put into each page before its own scripts. It only talks to the Beluga window that frames it, by
 * postMessage: packages/mac/src/plugins/bridge.ts answers. Plain JavaScript, served as it is.
 */
export const PAGE_SCRIPT = `(() => {
  'use strict';
  // Not a way around the addresses the manifest names.
  for (const name of ['RTCPeerConnection', 'webkitRTCPeerConnection', 'RTCDataChannel']) {
    try {
      delete window[name];
    } catch {}
  }
  const waiting = new Map();
  const listeners = new Map();
  let next = 1;
  let context = {};
  let isReady;
  const ready = new Promise((resolve) => (isReady = resolve));
  const post = (message) => window.parent.postMessage({ beluga: 1, ...message }, '*');
  const call = (method, ...args) =>
    new Promise((resolve, reject) => {
      const id = next++;
      waiting.set(id, { resolve, reject });
      post({ id, method, args });
    });
  // One can come before the page listens (it opened for it): it waits for the first who does.
  let held;
  const emit = (event, data) => {
    if ((event === 'command' || event === 'open') && !(listeners.get(event) || { size: 0 }).size) return void (held = { event, data });
    for (const fn of [...(listeners.get(event) || [])]) {
      try {
        fn(data);
      } catch (err) {
        report(err);
      }
    }
  };
  // Whether an update may load this page again now: each function the page gave, asked anew each time.
  const holds = new Set();
  const mayReload = async (ask) => {
    let why = '';
    for (const fn of holds) {
      try {
        const said = await fn();
        if (said === false || (typeof said === 'string' && said)) why = said || 'its page is in use.';
      } catch (err) {
        report(err);
        why = 'its page is in use.';
      }
    }
    post({ method: 'mayReload', args: [ask, why] });
  };
  const report = (err) => post({ method: 'log', args: ['error', String((err && (err.stack || err.message)) || err).slice(0, 4000)] });
  const paint = (theme) => {
    if (!theme) return;
    const root = document.documentElement;
    root.dataset.theme = theme.dark ? 'dark' : 'light';
    root.style.colorScheme = theme.dark ? 'dark' : 'light';
    for (const [name, value] of Object.entries(theme.tokens || {})) root.style.setProperty(name, value);
  };
  window.addEventListener('message', (e) => {
    const m = e.data;
    if (e.source !== window.parent || !m || m.beluga !== 1) return;
    if (m.event === 'hello' || m.event === 'context') {
      context = m.data;
      paint(context.theme);
      const corner = context.corner || { width: 0, height: 0 };
      document.documentElement.style.setProperty('--corner-w', corner.width + 'px');
      document.documentElement.style.setProperty('--corner-h', corner.height + 'px');
      if (m.event === 'hello') isReady(context);
      else emit('context', context);
      return;
    }
    if (m.event === 'mayReload') return void mayReload(m.data);
    if (m.event === 'files') return dropped(m.data);
    if (m.event === 'dictation') return heard(m.data);
    if (m.event === 'chat') return (chatEvents.get(m.data.key) || (() => {}))(m.data.event, m.data.data);
    if (m.event) return emit(m.event, m.data);
    const w = waiting.get(m.id);
    if (!w) return;
    waiting.delete(m.id);
    if (m.ok) w.resolve(m.result);
    else w.reject(new Error(m.error));
  });
  // Beluga's shortcuts (the command menu, Settings…) while the keyboard is here: those the page doesn't use itself.
  window.addEventListener('keydown', (e) => {
    // Beluga's own talk shortcut, in a field of the page; Esc and Return while it listens there.
    const t = context.talk;
    if (e.isTrusted && t && !e.repeat && e.code === t.code && e.metaKey === t.meta && e.ctrlKey === t.ctrl && e.altKey === t.alt && e.shiftKey === t.shift) {
      e.preventDefault();
      if (speaking) speaking.stop();
      else if (field()) dictate();
      return;
    }
    if (speaking && (e.key === 'Escape' || e.key === 'Enter')) {
      e.preventDefault();
      e.stopPropagation();
      return e.key === 'Escape' ? speaking.cancel() : speaking.stop();
    }
    if (!e.isTrusted || e.defaultPrevented || !(e.metaKey || e.ctrlKey)) return;
    const { key, code, metaKey, ctrlKey, altKey, shiftKey } = e;
    post({ method: 'key', args: [{ key, code, metaKey, ctrlKey, altKey, shiftKey }] });
  });
  window.addEventListener('error', (e) => report(e.error || e.message));
  window.addEventListener('unhandledrejection', (e) => report(e.reason));
  /* What a page does in a browser, done by the app: its window has no downloads, no drops from outside and no microphone for a frame. */
  const bytes = async (blob) => {
    const url = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result));
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
    return url.slice(url.indexOf(',') + 1);
  };
  const save = async (name, content) => (content instanceof Blob ? call('save', name, await bytes(content), true) : call('save', name, String(content), false));
  const copy = (text) => call('copy', String(text));
  try {
    Object.defineProperty(navigator.clipboard, 'writeText', { value: copy, configurable: true });
  } catch {}
  // <a download>: where it goes is asked in the app's Save panel. Read at once: a page lets go of its blob right after the click.
  const downloads = (a) => {
    if (!a.hasAttribute('download') || !/^(blob:|data:)/.test(a.href) && new URL(a.href, location.href).origin !== location.origin) return false;
    const name = a.download || decodeURIComponent(a.href.split(/[?#]/)[0].split('/').pop() || '') || 'file';
    fetch(a.href).then((r) => r.blob()).then((blob) => save(name, blob)).catch(report);
    return true;
  };
  const click = HTMLAnchorElement.prototype.click;
  HTMLAnchorElement.prototype.click = function () {
    if (!downloads(this)) click.call(this);
  };
  document.addEventListener('click', (e) => {
    const a = e.target instanceof Element ? e.target.closest('a[download]') : null;
    if (a && !e.defaultPrevented && downloads(a)) e.preventDefault();
  });
  // Files dropped from outside the app, as the drop a browser makes of them.
  const dropped = ({ x, y, files }) => {
    const data = new DataTransfer();
    for (const f of files) data.items.add(new File([Uint8Array.from(atob(f.base64), (c) => c.charCodeAt(0))], f.name, { type: f.type }));
    const at = document.elementFromPoint(x, y) || document.body;
    for (const type of ['dragenter', 'dragover', 'drop']) at.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, composed: true, clientX: x, clientY: y, dataTransfer: data }));
  };
  // Beluga's own dictation: it listens, shows itself and writes down what you say; the page gets the words.
  let speaking;
  const field = () => {
    const el = document.activeElement;
    return el && !el.readOnly && !el.disabled && (el.isContentEditable || el.tagName === 'TEXTAREA' || (el.tagName === 'INPUT' && /^(text|search|url|email|tel)$/.test(el.type))) ? el : undefined;
  };
  const heard = ({ text, state, error }) => {
    const s = speaking;
    if (!s) return;
    if (state === 'end') {
      speaking = undefined;
      s.close();
    }
    try {
      if (state === 'end') s.onEnd(text, error);
      else s.onText(text, state);
    } catch (err) {
      report(err);
    }
  };
  const dictate = (o = {}) => {
    if (speaking) return speaking;
    const into = field();
    const typed = into && 'setRangeText' in into;
    // What Beluga's strings and its two buttons go on: the box you name (or a function that finds it), else the field itself.
    const box = () => (typeof o.box === 'function' ? o.box() : o.box) || (into && into.closest('[data-voice-box]')) || into;
    let marked;
    let started = false;
    const mark = (el) => {
      if (el === marked) return;
      if (marked) delete marked.dataset.voice;
      marked = el;
      if (marked) marked.dataset.voice = '';
    };
    let first;
    const spot = follow(box, ({ shown, rect, under }, el) => {
      mark(el);
      const data = { shown, ...(shown ? { rect: { x: rect.x, y: rect.y, width: rect.width, height: rect.height }, under, live: Boolean(o.onText || typed), radius: parseFloat(getComputedStyle(el).borderTopLeftRadius) || 0 } : {}) };
      return { data, send: (put) => (started ? void call('dictate', 'at', put).catch(report) : (first = put)) };
    });
    // The words come into the field as you speak, the last ones still changing; at the end once more as typing is, so ⌘Z takes them out.
    const from = typed ? (into.selectionStart ?? into.value.length) : 0;
    let long = 0;
    const live = (text) => {
      if (!typed || !into.isConnected) return;
      const before = into.value.slice(0, from);
      const said = text && before && !/\\s$/.test(before) ? ' ' + text : text;
      into.setRangeText(said, from, from + long, 'end');
      long = said.length;
      into.dispatchEvent(new Event('input', { bubbles: true }));
    };
    const put = (text) => {
      if (!into || !into.isConnected) return;
      live('');
      if (!text) return;
      into.focus();
      const before = typed ? into.value.slice(0, from) : '';
      const said = (before && !/\\s$/.test(before) ? ' ' : '') + text;
      if (!document.execCommand('insertText', false, said) && typed) {
        into.setRangeText(said, from, from, 'end');
        into.dispatchEvent(new Event('input', { bubbles: true }));
      }
    };
    speaking = Object.freeze({
      close: () => {
        spot.close();
        mark();
      },
      onText: o.onText || (o.onEnd ? () => {} : live),
      onEnd: o.onEnd || put,
      stop: () => call('dictate', 'stop').catch(report),
      cancel: () => call('dictate', 'cancel').catch(report),
    });
    started = true;
    call('dictate', 'start', first).catch((err) => heard({ state: 'end', text: '', error: err.message }));
    return speaking;
  };
  // Where an element of the page is, for what Beluga draws over it: put(spot) at each change. at() may be another one after the page drew itself again.
  const follow = (at, put) => {
    let el;
    let sent;
    let frame;
    const covered = (r) => {
      for (const [x, y] of [[0.5, 0.5], [0.2, 0.15], [0.8, 0.15], [0.2, 0.85], [0.8, 0.85]]) {
        const top = document.elementFromPoint(r.x + r.width * x, r.y + r.height * y);
        if (top && top !== el && !el.contains(top) && !top.contains(el)) return true;
      }
      return Boolean(document.querySelector('dialog:modal')) && !el.closest('dialog');
    };
    const look = () => {
      frame = undefined;
      const next = at();
      if (next !== el) {
        if (el) size.unobserve(el);
        el = next;
        if (el) size.observe(el);
      }
      const r = el && el.isConnected && el.checkVisibility() ? el.getBoundingClientRect() : undefined;
      const shown = Boolean(r && r.width > 1 && r.height > 1);
      const spot = put({ shown, ...(shown ? { rect: r, under: covered(r) } : {}) }, el);
      const text = JSON.stringify(spot.data);
      if (text === sent) return;
      sent = text;
      spot.send(spot.data);
    };
    const soon = () => (frame ??= requestAnimationFrame(look));
    const size = new ResizeObserver(() => look());
    const moves = ['scroll', 'transitionrun', 'transitionend', 'animationend', 'click', 'keyup', 'toggle', 'close'];
    for (const type of moves) document.addEventListener(type, soon, true);
    window.addEventListener('resize', look);
    // What none of those tells (a part above it that grew).
    const timer = setInterval(() => document.hidden || look(), 400);
    look();
    return {
      look,
      soon,
      close() {
        clearInterval(timer);
        cancelAnimationFrame(frame);
        size.disconnect();
        for (const type of moves) document.removeEventListener(type, soon, true);
        window.removeEventListener('resize', look);
      },
    };
  };
  // Beluga's own chat over an element of the page.
  let spots = 0;
  const chatEvents = new Map();
  const chat = (element, spec) => {
    const key = 'chat' + ++spots;
    const heard = new Map();
    let at = element;
    let now = { ...spec };
    let gone = false;
    chatEvents.set(key, (event, data) => (heard.get(event) || []).forEach((fn) => fn(data)));
    const spot = follow(() => at, ({ shown, rect, under }) => ({
      data: { ...now, shown, ...(shown ? { rect: { x: rect.x + at.clientLeft, y: rect.y + at.clientTop, width: at.clientWidth, height: at.clientHeight }, under } : {}) },
      send: (put) => gone || call('chat.put', key, put).catch(report),
    }));
    return Object.freeze({
      /** Another chat, note or codes: only what you name changes. */
      update(next) {
        now = { ...now, ...next };
        if (!gone) spot.look();
      },
      /** The page drew itself again: the chat is over this element now. */
      move(next) {
        if (gone) return;
        if (next === at) return void spot.soon();
        at = next;
        spot.look();
      },
      write: (text) => call('chat.write', key, text),
      /** The keyboard goes to its message box. Needs "beluga". */
      focus: () => call('chat.focus', key),
      /** on('start', (chat) => …): a new chat began. on('ref', (code) => …): one of your codes was clicked. */
      on(event, fn) {
        heard.set(event, [...(heard.get(event) || []), fn]);
      },
      close() {
        if (gone) return;
        gone = true;
        spot.close();
        chatEvents.delete(key);
        call('chat.drop', key).catch(report);
      },
    });
  };
  // What a project's team shares: of the project the page is about, or of the one you name with in(project).
  const here = new Map();
  const teamOf = (project) => {
    const ask = (name, ...args) => call('team', name, args, project() || null);
    const at = () => project() || '';
    return {
      shared: Object.freeze({
        get: (key) => ask('shared.get', key).then((v) => v ?? undefined),
        /** { key, value, by: { id, name, me }, at, version } */
        entry: (key) => ask('shared.entry', key).then((v) => v ?? undefined),
        all: (prefix) => ask('shared.all', prefix ?? ''),
        entries: (prefix) => ask('shared.entries', prefix ?? ''),
        /** set(key, value, { if: version }): only while it is still the version you read ('' : only when it isn't there). */
        set: (key, value, only) => ask('shared.set', key, value ?? null, ...(only ? [only] : [])),
        remove: (key) => ask('shared.remove', key),
        /** What lost to a change made at the same time, newest first. */
        older: (key) => ask('shared.older', key),
        in: (id) => teamOf(() => id).shared,
      }),
      team: Object.freeze({
        /** { me, sharing: 'none' | 'ask' | 'on' | 'off', people: [{ id, name, online, version, here }] } */
        people: () => ask('people'),
        /** Beluga asks the user to share this plugin's data for the project → true once they said yes. */
        share: () => call('team.share', project() || null),
        /** A word of the moment: on('say') hears it. */
        say: (topic, data) => ask('say', topic, data ?? null),
        /** Where the user is now (null: nowhere). It lasts while the page is open. */
        here(data) {
          clearInterval(here.get(at()));
          here.delete(at());
          if (data !== null && data !== undefined) here.set(at(), setInterval(() => ask('here', data).catch(() => {}), 20000));
          return ask('here', data ?? null);
        },
        /** claim(key, { minutes, note }) → { mine, by, until, sure } */
        claim: (key, o) => ask('claim', key, ...(o ? [o] : [])),
        release: (key) => ask('release', key),
        claims: () => ask('claims'),
        /** tell(person id, { title, body, screen, ref }): a notification for them. */
        tell: (person, note) => ask('tell', person, note),
        in: (id) => teamOf(() => id).team,
      }),
    };
  };
  const ofTeam = teamOf(() => context.project && context.project.id);
  window.beluga = Object.freeze({
    /** Resolves with the context once Beluga has said hello. */
    ready,
    get context() {
      return context;
    },
    /** on('context' | 'state' | 'command' | 'open' | 'toolbar' | 'storage' | 'shared' | 'people' | 'say' | 'claims', fn) returns a function that stops it. */
    on(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(fn);
      if (held && held.event === event) {
        const { data } = held;
        held = undefined;
        setTimeout(() => emit(event, data));
      }
      if (event === 'state') call('state.watch').catch(report);
      return () => listeners.get(event).delete(fn);
    },
    /** beforeReload(fn): asked before a new version loads the page again. fn returns false, or why in a few words, for "not now". Returns a function that stops it. */
    beforeReload(fn) {
      holds.add(fn);
      call('beforeReload', true).catch(report);
      return () => {
        holds.delete(fn);
        if (!holds.size) call('beforeReload', false).catch(report);
      };
    },
    state: () => call('state'),
    open: (to) => call('open', to),
    openExternal: (url) => call('openExternal', url),
    toast: (text, tone) => call('toast', text, tone),
    badge: (place, value) => call('badge', place, value),
    resize: (height) => call('resize', height),
    /** Tabs, buttons and menus in Beluga's own toolbar; on('toolbar', (id) => …) hears a click. */
    toolbar: (toolbar) => call('toolbar', toolbar),
    storage: Object.freeze({
      all: () => call('storage.all'),
      get: (key) => call('storage.get', key),
      set: (key, value) => call('storage.set', key, value),
      remove: (key) => call('storage.set', key, null),
    }),
    shared: ofTeam.shared,
    team: ofTeam.team,
    /** notify({ title, body, screen, ref }): in the bell and on the phone; a click opens the screen, and on('open') gets the ref. */
    notify: (note) => call('team', 'notify', [note], (context.project && context.project.id) || null),
    /** save(name, text or Blob): the Save panel. A click on <a download> does the same. */
    save,
    copy,
    /** dictate(): Beluga's dictation into the field you are in, or, with { onText(text), onEnd(text, error) }, the words for the page. box: the element your field is drawn in (or give that data-voice-box); it has data-voice meanwhile. → { stop, cancel } */
    dictate,
    /** chat(element, { chat, project, note, refs }): Beluga's own chat, over that element. */
    chat,
    /** menu(items, at): Beluga's menu at an element or { x, y }; the id picked, or undefined. */
    menu: (items, at) => {
      const r = at instanceof Element ? at.getBoundingClientRect() : undefined;
      return call('menu', items, r ? { x: r.left, y: r.bottom + 4 } : { x: at.x, y: at.y }).then((id) => id ?? undefined);
    },
    /** confirm({ title, message, confirm, destructive }): Beluga's dialog; true or false. */
    confirm: (question) => call('confirm', question),
    chats: Object.freeze({
      start: (chat) => call('chats.start', chat),
      send: (chat, text) => call('chats.send', chat, text),
    }),
    program: Object.freeze({
      start: (id, project) => call('program.start', id, project),
      stop: (id, project) => call('program.stop', id, project),
    }),
    call: (method, ...args) => call('call', method, args),
    log: (...parts) => post({ method: 'log', args: ['info', parts.map(String).join(' ').slice(0, 4000)] }),
  });
  post({ method: 'hello', args: [] });
})();
`;

/** What a page looks like before its own styles: Beluga's font, colours and controls. In a layer, so any rule of the page's wins. */
export const PAGE_CSS = `@layer beluga {
  *, ::before, ::after { box-sizing: border-box; }
  html { font: 13px/1.5 var(--font, system-ui); color: var(--text); background: transparent; -webkit-font-smoothing: antialiased; }
  body { margin: 0; }
  a { color: var(--accent); }
  button, input, select, textarea { font: inherit; color: inherit; }
  button { min-height: var(--control-h, 22px); padding: 0 12px; border: 0; border-radius: var(--control-radius, 5px); background: var(--control, var(--bg-raised)); box-shadow: var(--control-bezel, 0 0 0 0.5px var(--hairline-strong)); font-size: 13px; white-space: nowrap; cursor: default; transition: background var(--dur-fast, 120ms), transform var(--dur-fast, 120ms) var(--ease-out, ease-out); }
  button:hover { background: var(--control-hover, var(--bg-hover)); }
  button:active { background: var(--control-press, var(--bg-press)); scale: 0.97; }
  button:disabled { opacity: var(--control-disabled, 0.5); scale: none; }
  button.large { min-height: var(--control-h-large, 28px); padding: 0 16px; border-radius: var(--control-radius-large, 6px); }
  button.quiet { background: none; box-shadow: none; color: var(--text-2); }
  button.quiet:hover { background: var(--bg-hover); color: var(--text); }
  button.primary { background: var(--control-accent, var(--accent)); box-shadow: 0 0 0 0.5px var(--control-accent-edge, transparent), var(--control-drop, 0 0 0 transparent); color: var(--on-accent); }
  button.primary:hover { background: var(--control-accent-hover, var(--accent)); }
  button.primary:active { background: var(--control-accent-press, var(--accent)); }
  button.danger, button.danger:hover { background: var(--error-fill, var(--error)); box-shadow: none; color: var(--on-error-fill, #fff); }
  input, select, textarea { min-height: var(--control-h-large, 28px); padding: 4px 8px; border: 0; border-radius: var(--control-radius-large, 6px); outline: none; background: var(--bg-raised); box-shadow: 0 0 0 0.5px var(--hairline-strong); }
  input:is([type='checkbox'], [type='radio'], [type='range'], [type='color']) { min-height: 0; padding: 0; box-shadow: none; accent-color: var(--accent); }
  /* Beluga listens at it: its strings are its outline (beluga.dictate). */
  [data-voice] { border-color: transparent !important; outline-color: transparent !important; box-shadow: none !important; }
  input:focus-visible, select:focus-visible, textarea:focus-visible { box-shadow: 0 0 0 1.5px color-mix(in srgb, var(--accent) 60%, transparent); }
  ::placeholder { color: var(--text-3); }
  button:focus-visible, a:focus-visible, summary:focus-visible, [tabindex]:focus-visible { outline: none; box-shadow: var(--focus-ring, 0 0 0 3px color-mix(in srgb, var(--accent) 50%, transparent)); }
  hr { border: 0; border-top: 0.5px solid var(--hairline); }
  code, pre { font-family: var(--font-mono, ui-monospace, monospace); font-size: 0.92em; }
  ::selection { background: color-mix(in srgb, var(--accent) 30%, transparent); }
}
`;
