import { useEffect, useRef, useState } from 'react';
import { abilityWords } from '@beluga/plugins/manifest.js';
import { type PluginView, pluginsOn } from '@beluga/plugins/model.js';
import { Button } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { webServed } from '../lib/boot.js';
import { PluginFrame } from './PluginFrame.js';
import { startMod } from './mods.js';
import { reloadWindow, safeWindow, turnOffCrashed } from './safe.js';
import { Slot } from './slots.js';
import { useConsentOpen, usePlugins } from './use-plugins.js';
import s from './plugins.module.css';

/**
 * Your plugins at work in this window: their styles, the pages nobody sees and their mods. Mounted
 * once (App.tsx). Each follows its plugin's `rev`, so a reload swaps it in place.
 */
export function PluginLayer() {
  const state = usePlugins();
  if (safeWindow()) return <SafeNote />;
  const on = pluginsOn(state);
  return (
    <>
      {on.map((p) => (p.manifest?.styles.length ? <Styles key={p.id} plugin={p} /> : null))}
      {webServed() ? null : (
        <>
          {on.map((p) => (p.manifest?.background ? <PluginFrame key={p.id} plugin={p} page={p.manifest.background} title={p.name} hidden /> : null))}
          <Mods plugins={state.items.filter((p) => p.status === 'on' && !state.paused && p.manifest?.mod)} />
        </>
      )}
      <Slot name="window" />
    </>
  );
}

function Styles({ plugin }: { plugin: PluginView }) {
  const { home } = useBeluga();
  const [css, setCss] = useState('');
  useEffect(() => {
    let alive = true;
    // The old styles stay until the new ones are here: no flash of Beluga's own look on a reload.
    void home.api.plugins.styles(plugin.id).then((text) => alive && setCss(text as string), () => undefined);
    return () => {
      alive = false;
    };
  }, [home, plugin.id, plugin.rev]);
  // Never over the words of a yes: the sheet that turns a plugin on, or an approval while a plugin that can ask for one
  // (`chats`), and isn't trusted with everything anyway, has styles here.
  const canAsk = plugin.abilities.includes('chats') && !abilityWords(plugin.abilities).some((a) => a.full);
  const approving = useApp((st) => st.approvals.length > 0);
  const off = useConsentOpen() || (canAsk && approving);
  useEffect(() => {
    if (!css || off) return;
    const el = document.createElement('style');
    el.dataset.pluginStyle = plugin.id;
    el.textContent = css;
    document.head.append(el);
    return () => el.remove();
  }, [css, plugin.id, off]);
  return null;
}

/** The mods that run, each by its plugin and rev. */
function Mods({ plugins }: { plugins: readonly PluginView[] }) {
  const { home } = useBeluga();
  const actions = useActions();
  const running = useRef(new Map<string, { readonly key: string; readonly reloads: boolean; readonly stop: () => void }>());
  const [crashed, setCrashed] = useState<ReadonlySet<string>>();
  useEffect(() => void turnOffCrashed(home).then(setCrashed), [home]);
  const wanted = plugins.map((p) => `${p.id}@${p.key}/${p.rev}`).join();
  useEffect(() => {
    if (!crashed) return;
    const now = new Map(plugins.filter((p) => !crashed.has(p.id)).map((p) => [p.id, p]));
    for (const [id, r] of [...running.current]) {
      const next = now.get(id);
      if (next && r.key === `${next.key}/${next.rev}`) continue;
      // It said it can't undo what it did: the window starts over, and your agents and terminals keep running.
      if (r.reloads) return reloadWindow(false);
      r.stop();
      running.current.delete(id);
    }
    for (const [id, plugin] of now) {
      if (!running.current.has(id)) running.current.set(id, { key: `${plugin.key}/${plugin.rev}`, reloads: Boolean(plugin.manifest?.modReloadsWindow), stop: startMod({ plugin, client: home, actions }) });
    }
    // One that crashed the window may start again once you turn it on again (it has another key then).
  }, [wanted, crashed]);
  useEffect(
    () => () => {
      for (const r of running.current.values()) r.stop();
      running.current.clear();
    },
    [],
  );
  return null;
}

/** A window opened with none of them: said, with the way back. */
function SafeNote() {
  return (
    <div className={s.safe} role="status">
      <span>Plugins are off in this window</span>
      <Button size="small" onClick={() => reloadWindow(false)}>
        Turn Back On
      </Button>
    </div>
  );
}
