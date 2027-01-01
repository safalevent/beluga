import { useEffect, useRef, useState } from 'react';
import { PLUGIN_DOCS_URL } from '@beluga/plugins/guide.js';
import { type PluginView, type PluginsState, pluginsOn } from '@beluga/plugins/model.js';
import { appDropScale } from '../chat/drop-model.js';
import { Checkbox, FormSheet } from '../components/FormSheet.js';
import { Icon } from '../components/Icon.js';
import { ActionsDropdown } from '../components/SpecMenu.js';
import { Button, Segmented, cx } from '../components/ui.js';
import { PlacesPreview } from '../layout/PlacesBar.js';
import { useActions } from '../lib/actions.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { inApp } from '../lib/boot.js';
import { openFolderInFinder } from '../lib/files.js';
import { revealLabel } from '../lib/os-words.js';
import { setPrefs, usePrefs } from '../lib/prefs.js';
import { pickFiles, pickFolders } from '../lib/projects.js';
import { openSheet } from '../lib/sheets.js';
import { openExternal } from '../lib/system.js';
import { changePlugin } from '../plugins/builder.js';
import { type LineChoice, NO_CHOICE, type PlaceSpot } from '../plugins/place-choice.js';
import { spotOf } from '../plugins/places.js';
import { namesOf, shareWords } from '../plugins/share-words.js';
import { Consent } from '../plugins/PluginConsent.js';
import { sized, useKept } from '../plugins/kept.js';
import { PluginMark } from '../plugins/PluginIcon.js';
import { reloadWindow, safeWindow } from '../plugins/safe.js';
import { Group, Row, Switch } from './settings-controls.js';
import s from '../plugins/plugins.module.css';

/**
 * Settings › Plugins (docs/plugins.md): the folders and zips that change Beluga. One starts off;
 * turning it on says what it can do first, and so does a reload that wants more.
 */

const words = (err: unknown): string => (err instanceof Error ? err.message : String(err));

export function PluginsSettings() {
  const { home } = useBeluga();
  const [state, setState] = useState(() => home.store.getState().plugins);
  useEffect(() => home.store.subscribe(() => setState(home.store.getState().plugins)), [home]);
  const [asking, setAsking] = useState<string>();
  const api = home.api.plugins;
  const attempt = async (what: () => Promise<unknown>): Promise<void> => {
    try {
      await what();
    } catch (err) {
      toast(home, words(err), 'error');
    }
  };
  /** Added: what it can do comes right after, so it is one step for you. */
  const add = (from: string): Promise<void> =>
    attempt(async () => {
      const { id } = (await api.add(from)) as { id: string };
      const now = home.store.getState().plugins.items.find((p) => p.id === id);
      if (now?.status !== 'on') setAsking(id);
    });
  const drop = useDrop((paths) => paths[0] && void add(paths[0]));
  const asked = state.items.find((p) => p.id === asking);
  return (
    <div ref={drop.ref}>
      <p className={s.lead}>A plugin is one folder or zip file that changes Beluga: how it looks, what is in the sidebar, and what pages it has.</p>
      <div className={s.bar}>
        <Button variant="primary" icon="wand" onClick={() => openSheet({ kind: 'idea' })}>
          Make a Plugin…
        </Button>
        <ActionsDropdown
          align="start"
          items={[
            { label: 'A Folder…', icon: 'folder', onSelect: () => void pickFolders('Choose the plugin’s folder').then((p) => (p?.[0] ? add(p[0]) : undefined)) },
            ...(inApp() ? [{ label: 'A Zip File…', icon: 'archive' as const, onSelect: () => void pickFiles('Choose the plugin’s zip').then((p) => (p?.[0] ? add(p[0]) : undefined)) }] : []),
          ]}
        >
          <Button>Add One You Have…</Button>
        </ActionsDropdown>
        <Button variant="quiet" onClick={() => void openExternal(PLUGIN_DOCS_URL)}>
          Learn More
        </Button>
      </div>
      <section className={cx(drop.over && s.drop)} data-plugins-list>
        <Group title="Your plugins">
          {state.items.map((p) => (
            <PluginRow key={p.id} plugin={p} paused={state.paused} onAsk={() => setAsking(p.id)} attempt={attempt} />
          ))}
          {state.items.length ? null : <div className={s.empty}>No plugins yet. {inApp() ? 'Drop a folder or a zip here, or make one.' : 'Make one above.'}</div>}
        </Group>
      </section>
      <FromTeam state={state} attempt={attempt} />
      <PlacesGroup state={state} />
      {state.items.length ? (
        <Group title="If something breaks">
          <Row label="Pause All Plugins" detail="Each keeps its own switch, for when you turn them back on.">
            <Switch label="Pause All Plugins" on={state.paused} onChange={(on) => void attempt(() => api.pause(on))} />
          </Row>
          <Row label="Reload Without Plugins" detail="Also in the Help menu. In a terminal: beluga plugins off">
            <Button size="small" onClick={() => reloadWindow(!safeWindow())}>
              {safeWindow() ? 'Reload With Plugins' : 'Reload'}
            </Button>
          </Row>
        </Group>
      ) : null}
      {asked ? <Consent plugin={asked} onClose={() => setAsking(undefined)} /> : null}
    </div>
  );
}

function PluginRow({ plugin: p, paused, onAsk, attempt }: { plugin: PluginView; paused: boolean; onAsk: () => void; attempt: (what: () => Promise<unknown>) => Promise<void> }) {
  const { home, ui } = useBeluga();
  const api = home.api.plugins;
  const actions = useActions();
  const [open, setOpen] = useState(false);
  const [sheet, setSheet] = useState<'remove' | 'kept'>();
  const on = p.status === 'on' || p.status === 'asks';
  const count = p.problems.length;
  const line = p.status === 'broken' ? 'Can’t be read' : p.status === 'asks' ? 'Wants to do more. Waits for your yes.' : paused && on ? 'Paused' : (p.manifest?.description ?? p.dir);
  return (
    <div className={s.item} data-plugin-row={p.id}>
      <div className={s.itemRow}>
        <PluginMark plugin={p} />
        <div className={s.itemText}>
          <div className={s.itemName}>
            <span translate="no">{p.name}</span>
            {p.source === 'example' ? <span className={s.version}>Comes with Beluga</span> : p.manifest ? <span className={s.version}>{p.manifest.version}{p.manifest.author ? ` · ${p.manifest.author}` : ''}</span> : null}
          </div>
          <div className={cx(s.itemDetail, (p.status === 'asks' || p.status === 'broken') && s.warn)} title={line}>
            {line}
          </div>
        </div>
        <div className={s.tools}>
          {count ? (
            <Button size="small" variant="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
              {count === 1 ? '1 Problem' : `${count} Problems`}
            </Button>
          ) : null}
          {p.status === 'asks' ? (
            <Button size="small" variant="primary" onClick={onAsk}>
              Look…
            </Button>
          ) : null}
          <Button
            size="small"
            onClick={() => {
              ui.patch({ settings: undefined });
              changePlugin(actions, p);
            }}
          >
            Change…
          </Button>
          <ActionsDropdown
            align="end"
            items={[
              { label: 'Reload', icon: 'refresh', onSelect: () => void attempt(() => api.reload(p.id)) },
              { label: open ? 'Hide the Log' : 'Show the Log', icon: 'terminal', onSelect: () => setOpen(!open) },
              { label: revealLabel(), icon: 'folder', onSelect: () => void openFolderInFinder(home, p.dir) },
              { label: 'What It Keeps…', icon: 'archive', onSelect: () => setSheet('kept') },
              ...(p.abilities.includes('notify') || p.abilities.includes('team') ? [{ label: p.muted ? 'Turn On Notifications' : 'Turn Off Notifications', icon: 'bell' as const, onSelect: () => void attempt(() => api.mute(p.id, !p.muted)) }] : []),
              ...(p.manifest?.homepage ? [{ label: 'Website', icon: 'external' as const, onSelect: () => void openExternal(p.manifest!.homepage!) }] : []),
              // The example goes and comes with Beluga: its switch is all it has.
              ...(p.source === 'example' ? [] : [{ label: 'Remove…', icon: 'trash' as const, danger: true, separate: true, onSelect: () => setSheet('remove') }]),
            ]}
          >
            <Button size="small" variant="quiet" aria-label={`More for ${p.name}`}>
              <Icon name="more" size={14} />
            </Button>
          </ActionsDropdown>
          <Switch label={p.name} on={on} onChange={(v) => (v ? onAsk() : void attempt(() => api.turnOff(p.id)))} />
        </div>
      </div>
      {on && p.updates ? <Updates plugin={p} paused={paused} onAsk={onAsk} attempt={attempt} /> : null}
      {p.status === 'on' && !paused ? <Spot plugin={p} /> : null}
      {p.status === 'on' && !paused ? <TeamRows plugin={p} attempt={attempt} /> : null}
      {open ? <Log id={p.id} rev={p.rev} problems={count} /> : null}
      {sheet === 'remove' ? <RemoveSheet plugin={p} onClose={() => setSheet(undefined)} /> : null}
      {sheet === 'kept' ? <KeptSheet plugin={p} onClose={() => setSheet(undefined)} /> : null}
    </div>
  );
}

/** Whether its new versions install by themselves, and why the newest one isn't here. */
function Updates({ plugin: p, paused, onAsk, attempt }: { plugin: PluginView; paused: boolean; onAsk: () => void; attempt: (what: () => Promise<unknown>) => Promise<void> }) {
  const { home } = useBeluga();
  const { on, state, text } = p.updates!;
  return (
    <div className={s.teamRow} data-plugin-updates={state ?? (on ? 'on' : 'off')}>
      <span>
        <span className={s.itemDetail}>Update automatically</span>
        {text && !paused ? <span className={cx(s.updateText, state !== 'waits' && s.warn)}>{text}</span> : null}
      </span>
      {state === 'asks' && p.status === 'on' && !paused ? (
        <Button size="small" variant="primary" onClick={onAsk}>
          Look…
        </Button>
      ) : null}
      <Switch label={`Update ${p.name} automatically`} on={on} onChange={(v) => void attempt(() => home.api.plugins.setUpdates(p.id, v))} />
    </div>
  );
}

const SHOWN_TEAMS = 3;

/** The projects whose team it can share with, each with your answer. */
function TeamRows({ plugin: p, attempt }: { plugin: PluginView; attempt: (what: () => Promise<unknown>) => Promise<void> }) {
  const { home } = useBeluga();
  const { team } = home.store.getState().plugins;
  const [all, setAll] = useState(false);
  // The shared ones first; the rest of a long list on a click.
  const mine = (team?.shares.filter((x) => x.plugin === p.id) ?? []).sort((a, b) => Number(b.state === 'on') - Number(a.state === 'on'));
  if (!mine.length) return null;
  const shown = all || mine.length <= SHOWN_TEAMS + 1 ? mine : mine.slice(0, Math.max(SHOWN_TEAMS, mine.filter((x) => x.state === 'on').length));
  return (
    <>
      {shown.map((x) => {
        const name = home.store.getState().projects.find((r) => r.id === x.project)?.name ?? x.project;
        const label = `Share ${p.name} on ${name}`;
        return (
          <div key={x.project} className={s.teamRow} data-plugin-share={x.project}>
            <span className={s.itemDetail} title={shareWords(p.name, x.people)}>
              Share <span translate="no">{name}</span> with <span translate="no">{namesOf(x.people) || 'its team'}</span>
              {x.state === 'on' && !x.using.length && x.people.length ? `. ${x.people.length > 1 ? 'None of them uses' : `${x.people[0]!} doesn’t use`} it there yet` : ''}
            </span>
            <Switch label={label} on={x.state === 'on'} onChange={(on) => void attempt(() => home.api.plugins.share(p.id, x.project, on))} />
          </div>
        );
      })}
      {shown.length < mine.length ? (
        <div className={s.teamRow}>
          <Button size="small" variant="quiet" onClick={() => setAll(true)}>
            {mine.length - shown.length} More Projects
          </Button>
        </div>
      ) : null}
    </>
  );
}

/** What teammates ask you for, and the plugins they use that you don't have. */
function FromTeam({ state, attempt }: { state: PluginsState; attempt: (what: () => Promise<unknown>) => Promise<void> }) {
  const { home } = useBeluga();
  const api = home.api.plugins;
  const { asks = [], offers = [] } = state.team ?? {};
  if (!asks.length && !offers.length) return null;
  const project = (id: string): string => home.store.getState().projects.find((p) => p.id === id)?.name ?? id;
  return (
    <Group title="With your teams">
      {asks.map((a) => (
        <Row key={a.id} label={`${a.who} would like ${a.name}`} detail="It goes as a zip. Private files, such as .env, stay out.">
          <Button size="small" variant="quiet" onClick={() => void attempt(() => api.answerAsk(a.id, false))}>
            Not Now
          </Button>
          <Button size="small" variant="primary" onClick={() => void attempt(() => api.answerAsk(a.id, true))}>
            Send
          </Button>
        </Row>
      ))}
      {offers.map((o) => (
        <Row key={`${o.plugin} ${o.project}`} label={`${o.name} ${o.version}`} detail={o.asked ? `You asked ${o.asked}. It comes here once they send it.` : `${namesOf(o.by.map((b) => b.name))} ${o.by.length > 1 ? 'use' : 'uses'} it on ${project(o.project)}${o.have ? `. You have ${o.have}` : ''}`}>
          <Button size="small" variant="quiet" onClick={() => void attempt(() => api.notNow(o.plugin, o.project))}>
            {o.asked ? 'Remove' : 'Not Now'}
          </Button>
          {o.asked ? null : (
            <Button size="small" variant="primary" onClick={() => void attempt(() => api.askFor(o.plugin, o.project))}>
              Ask {o.by[0]!.name}
            </Button>
          )}
        </Row>
      ))}
    </Group>
  );
}

const SPOTS: ReadonlyArray<{ readonly value: PlaceSpot; readonly label: string; readonly hint: string }> = [
  { value: 'bar', label: 'Bottom Bar', hint: 'Beside Chats, Work, Pod and Files' },
  { value: 'row', label: 'Own Row', hint: 'A second row in the same card' },
  { value: 'sidebar', label: 'Sidebar', hint: 'A row at the top of the sidebar' },
  { value: 'hidden', label: 'Hidden', hint: 'Only when you search for it' },
];

/** Where its place is: what the plugin says, until you pick. */
function Spot({ plugin }: { plugin: PluginView }) {
  const prefs = usePrefs();
  const place = plugin.manifest?.sidebar?.places[0];
  if (!place) return null;
  return (
    <div className={s.spot}>
      <span>Show it in</span>
      <Segmented radio size="small" label={`Where ${plugin.name} shows`} value={spotOf(plugin.id, place, prefs)} options={SPOTS} onChange={(spot) => setPrefs({ placeAt: { ...prefs.placeAt, [plugin.id]: spot } })} />
    </div>
  );
}

const LINES: ReadonlyArray<{ readonly value: LineChoice; readonly label: string; readonly hint: string }> = [
  { value: 'auto', label: 'Automatic', hint: 'Side by side while they fit, then the row scrolls' },
  { value: 'fit', label: 'Side by Side', hint: 'All in sight, each as narrow as it must be' },
  { value: 'scroll', label: 'Scroll', hint: 'Always full size: scroll for the rest' },
  { value: 'hover', label: 'Open on Hover', hint: 'Small icons, with their names under the pointer' },
];

/** How the places behave, with the sidebar's card as it is now. */
function PlacesGroup({ state }: { state: PluginsState }) {
  const prefs = usePrefs();
  if (!pluginsOn(state).some((p) => p.manifest?.sidebar?.places.length)) return null;
  const mine = prefs.placesOrder.length > 0 || prefs.placesStyle !== 'auto' || Object.keys(prefs.placeAt).length > 0;
  return (
    <Group title="In the sidebar">
      <div className={s.preview}>
        <PlacesPreview />
        <div className={s.previewText}>
          <span className={s.previewTitle}>When there are many</span>
          <Segmented radio size="small" label="When there are many" value={prefs.placesStyle} options={LINES} onChange={(placesStyle) => setPrefs({ placesStyle })} />
          <span className={s.itemDetail}>Right-click a place in the sidebar to move it.</span>
          {mine ? (
            <Button size="small" variant="quiet" onClick={() => setPrefs(NO_CHOICE)}>
              Put Everything Back
            </Button>
          ) : null}
        </div>
      </div>
    </Group>
  );
}

function RemoveSheet({ plugin: p, onClose }: { plugin: PluginView; onClose: () => void }) {
  const { home } = useBeluga();
  const kept = useKept(p.id);
  const [withData, setWithData] = useState(false);
  return (
    <FormSheet
      title={`Remove ${p.name}?`}
      mark={<PluginMark plugin={p} />}
      intro={p.source === 'zip' ? 'Its files in Beluga are deleted.' : 'Its folder stays where it is.'}
      submitLabel="Remove"
      destructive
      onSubmit={async () => {
        await home.api.plugins.remove(p.id, withData);
        onClose();
      }}
      onCancel={onClose}
    >
      {kept?.bytes ? <Checkbox checked={withData} onChange={setWithData} label={`Delete what it keeps too (${sized(kept.bytes)})`} detail="Otherwise it is there again when you add the plugin again." /> : null}
    </FormSheet>
  );
}

const SHOWN_KEYS = 12;

function KeptSheet({ plugin: p, onClose }: { plugin: PluginView; onClose: () => void }) {
  const { home } = useBeluga();
  const kept = useKept(p.id);
  if (!kept) return null;
  const more = kept.keys.length - SHOWN_KEYS;
  return (
    <FormSheet
      title={`What ${p.name} keeps`}
      mark={<PluginMark plugin={p} />}
      intro={kept.bytes ? `${sized(kept.bytes)} on this computer. It lasts over reloads, updates and restarts.` : 'Nothing yet.'}
      submitLabel="Delete All of It"
      destructive
      hideSubmit={!kept.bytes}
      cancelLabel="Close"
      onSubmit={async () => {
        await home.api.plugins.clear(p.id);
        onClose();
      }}
      onCancel={onClose}
    >
      {kept.keys.length ? <pre className={s.log} translate="no">{[...kept.keys.slice(0, SHOWN_KEYS), ...(more > 0 ? [`… ${more} more`] : [])].join('\n')}</pre> : null}
    </FormSheet>
  );
}

function Log({ id, rev, problems }: { id: string; rev: number; problems: number }) {
  const { home } = useBeluga();
  const [text, setText] = useState('');
  useEffect(() => {
    let alive = true;
    const read = (): void =>
      void home.api.plugins.report(id).then((raw) => {
        const r = raw as { view: PluginView; programLog: readonly string[] };
        if (alive) setText([...r.view.problems.map((p) => `${p.from}: ${p.text}`), ...r.programLog].join('\n') || 'Nothing went wrong, and no program printed anything.');
      }, (err: unknown) => alive && setText(words(err)));
    read();
    const timer = setInterval(read, 2000);
    return () => {
      alive = false;
      clearInterval(timer);
    };
  }, [home, id, rev, problems]);
  return (
    <div className={s.problems}>
      <pre className={s.log} translate="no">{text}</pre>
    </div>
  );
}

/** A folder or a zip dropped on the list, in the app (a browser gets no paths). */
function useDrop(onPaths: (paths: readonly string[]) => void): { readonly ref: React.RefObject<HTMLDivElement | null>; readonly over: boolean } {
  const ref = useRef<HTMLDivElement>(null);
  const [over, setOver] = useState(false);
  const take = useRef(onPaths);
  take.current = onPaths;
  useEffect(() => {
    if (!inApp()) return;
    let off: (() => void) | undefined;
    let alive = true;
    void import('../lib/file-drop.js').then(async ({ onFileDrop }) => {
      const un = await onFileDrop((e) => {
        if (e.type === 'leave') return setOver(false);
        const r = ref.current?.getBoundingClientRect();
        const scale = appDropScale();
        const here = Boolean(r && e.position.x / scale >= r.left && e.position.x / scale <= r.right && e.position.y / scale >= r.top && e.position.y / scale <= r.bottom);
        setOver(here && e.type !== 'drop');
        if (here && e.type === 'drop') take.current(e.paths);
      });
      if (alive) off = un;
      else un();
    });
    return () => {
      alive = false;
      off?.();
    };
  }, []);
  return { ref, over };
}
