import { useMemo, useState } from 'react';
import type { PluginView } from '@beluga/plugins/model.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { Button, IconButton } from '../components/ui.js';
import { useActions } from '../lib/actions.js';
import { workspaceSignal } from '../layout/attention-model.js';
import { toast, useApp, useBeluga } from '../lib/beluga.js';
import { getPrefs, setPrefs } from '../lib/prefs.js';
import { PluginChat } from './PluginChat.js';
import { builderNote, changePlugin, putWords, setBuilder, useWords, wordsWritten } from './builder.js';
import s from './plugins.module.css';

/** Beside a plugin's page: say what to change, and see it change. The real chat, and always the same one for a plugin. */
export function PluginBuilder({ plugin }: { plugin: PluginView }) {
  return (
    <aside className={s.builder} aria-label={`Change ${plugin.name}`} data-plugin-builder={plugin.id}>
      <header className={s.builderHead}>
        <strong>Change {plugin.name}</strong>
        <IconButton icon="x" label="Close" onClick={() => setBuilder(plugin.id, false)} />
      </header>
      {plugin.source === 'folder' ? <Talk plugin={plugin} /> : <Copy plugin={plugin} />}
    </aside>
  );
}

function Talk({ plugin }: { plugin: PluginView }) {
  const { home } = useBeluga();
  const write = useWords(plugin.id);
  const project = useApp((st) => st.projects.find((p) => p.root && p.root === plugin.dir)?.name);
  const chat = useApp((st) => (plugin.chat && findWorkspace(st.projects, plugin.chat) ? plugin.chat : undefined));
  const working = useApp((st) => {
    const ws = chat ? findWorkspace(st.projects, chat) : undefined;
    return Boolean(ws && workspaceSignal(st, ws).working);
  });
  const note = useMemo(() => builderNote(plugin, project), [plugin.id, plugin.name, plugin.dir, project]);
  const count = plugin.problems.length;
  return (
    <>
      {/* While its agent works, it reads them itself. */}
      {count && !working ? (
        <div className={s.builderStrip} role="status">
          <span title={plugin.problems.at(-1)?.text}>{count === 1 ? '1 thing went wrong' : `${count} things went wrong`}</span>
          <Button size="small" onClick={() => putWords(plugin.id, 'Something went wrong in the plugin. Look at its status and fix it.')}>
            Ask to Fix
          </Button>
        </div>
      ) : null}
      <PluginChat
        chat={chat}
        dir={plugin.dir}
        note={chat ? undefined : note}
        write={write}
        onWritten={() => wordsWritten(plugin.id)}
        onStart={(id) => void home.api.plugins.keepChat(plugin.id, id).catch(() => undefined)}
        empty={{ title: 'What should it do?', detail: 'Say it in your own words. Your agent changes the plugin, and you see it beside this chat.' }}
      />
    </>
  );
}

/** One that isn't yours to change: a copy is. */
function Copy({ plugin }: { plugin: PluginView }) {
  const { home } = useBeluga();
  const actions = useActions();
  const [busy, setBusy] = useState(false);
  const copy = async (): Promise<void> => {
    setBusy(true);
    try {
      const { id } = (await home.api.plugins.copy(plugin.id)) as { id: string };
      const made = home.store.getState().plugins.items.find((p) => p.id === id);
      // Where you put the other one is where this one is.
      const { placeAt } = getPrefs();
      if (placeAt[plugin.id]) setPrefs({ placeAt: { ...placeAt, [id]: placeAt[plugin.id]! } });
      setBuilder(plugin.id, false);
      if (made) changePlugin(actions, made);
    } catch (err) {
      toast(home, err instanceof Error ? err.message : String(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className={s.note}>
      <strong className={s.noteTitle}>Make it yours first</strong>
      <span className={s.noteText}>{plugin.source === 'example' ? `${plugin.name} comes with Beluga, so an update would undo your changes.` : `${plugin.name} came from a zip, so the next zip would undo your changes.`} A copy is yours to change, and what it keeps goes along.</span>
      <span className={s.noteActions}>
        <Button variant="primary" disabled={busy} onClick={() => void copy()}>
          Make My Copy
        </Button>
      </span>
    </div>
  );
}
