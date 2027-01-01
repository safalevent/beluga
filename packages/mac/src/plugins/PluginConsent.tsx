import { useState } from 'react';
import { type AbilityWords, type Manifest, abilitiesOf, abilityWords } from '@beluga/plugins/manifest.js';
import type { PluginView } from '@beluga/plugins/model.js';
import { Checkbox, FormSheet } from '../components/FormSheet.js';
import { Icon, type IconName } from '../components/Icon.js';
import { cx } from '../components/ui.js';
import { useBeluga } from '../lib/beluga.js';
import { PluginMark } from './PluginIcon.js';
import { sized, useKept } from './kept.js';
import { useConsentSheet } from './use-plugins.js';
import s from './plugins.module.css';

const ABILITY_ICON: Readonly<Record<string, IconName>> = { mod: 'wrench', programs: 'terminal', beluga: 'command', chats: 'chat', read: 'eye', styles: 'palette', network: 'globe', team: 'people', notify: 'bell' };

/** What it can do, before it does any of it. */
export function Consent({ plugin: p, onClose }: { plugin: PluginView; onClose: () => void }) {
  const { home } = useBeluga();
  useConsentSheet();
  // A new version that wants to do more, while this one goes on: the sheet is about that one.
  const [next] = useState(p.status === 'on' ? p.updates?.next : undefined);
  // The list on screen is the list you say yes to: one that changes under the sheet is refused, and shows again.
  const [abilities] = useState(next ? abilitiesOf(next) : p.abilities);
  const [updates, setUpdates] = useState(p.updates?.on ?? false);
  const can = abilityWords(abilities);
  // The example's own is no news.
  const kept = useKept(p.id);
  const finds = p.status === 'off' && p.source !== 'example' && kept?.bytes ? sized(kept.bytes) : undefined;
  const fresh = new Set(next ? abilities.filter((a) => !p.abilities.includes(a)) : p.status === 'asks' ? p.asks : []);
  const full = can.some((a) => a.full);
  if (p.status === 'broken')
    return (
      <FormSheet title={`${p.name} can’t be read`} icon="alert" submitLabel="OK" hideSubmit cancelLabel="Close" onSubmit={onClose} onCancel={onClose}>
        <pre className={s.log} translate="no">{p.problems.map((x) => x.text).join('\n')}</pre>
      </FormSheet>
    );
  return (
    <FormSheet
      title={fresh.size ? `Let ${p.name} do more?` : `Turn on ${p.name}?`}
      mark={<PluginMark plugin={p} />}
      {...(p.manifest?.author ? { intro: `By ${p.manifest.author}. ${p.manifest.description ?? ''}` } : p.manifest?.description ? { intro: p.manifest.description } : {})}
      submitLabel={next ? 'Update' : 'Turn On'}
      cancelLabel="Not Now"
      onSubmit={async () => {
        // Only a choice you made: one that updates itself goes on when you left the box alone.
        await home.api.plugins.allow(p.id, [...abilities], ...(p.status === 'off' && p.updates && updates !== p.updates.on ? [updates] : []));
        onClose();
      }}
      onCancel={onClose}
    >
      <ul className={s.can} aria-label="What it can do">
        {finds ? <Can a={{ ability: 'kept', title: 'Find what was kept before', detail: `${finds} from the last time a plugin with this id was here.` }} icon="archive" /> : null}
        <Can a={{ ability: 'look', title: 'Add its own pages, and change the sidebar', detail: 'Its pages are kept apart from the rest of Beluga.' }} icon="sidebar" />
        {can.map((a) => (
          <Can key={a.ability} a={a} icon={ABILITY_ICON[a.ability] ?? 'info'} isNew={fresh.has(a.ability)}>
            {a.ability === 'programs' ? <Programs manifest={next ?? p.manifest} /> : null}
          </Can>
        ))}
      </ul>
      {p.status === 'off' && p.updates ? <Checkbox checked={updates} onChange={setUpdates} label="Update automatically" detail="New versions install by themselves. One that wants to do more asks you first." /> : null}
      {full ? <p className={s.trust}>{next ? 'Update it' : 'Turn it on'} only if you trust who made it. {p.source === 'folder' ? 'It runs what is in its folder, also after the folder changes.' : ''}</p> : null}
    </FormSheet>
  );
}

/** A command as a person reads it: its own files by name, and words for what Beluga fills in. */
const plainPart = (c: string): string => c.replaceAll('${plugin}/', '').replaceAll('${project}', '<the project’s folder>').replaceAll('${port}', '<a port>').replaceAll('${data}', '<its own data>').replaceAll('${plugin}', '<its folder>');

function Programs({ manifest }: { manifest: Manifest | undefined }) {
  return (
    <div className={s.commands} translate="no">
      {manifest?.programs.map((x) => (
        <div key={x.id}>{x.command.map(plainPart).join(' ')}</div>
      ))}
    </div>
  );
}

function Can({ a, icon, isNew, children }: { a: AbilityWords; icon: IconName; isNew?: boolean; children?: React.ReactNode }) {
  return (
    <li className={cx(a.full && s.full)} data-ability={a.ability}>
      <Icon name={icon} size={16} />
      <div>
        <div className={s.canTitle}>
          {a.title}
          {isNew ? <span className={s.warn}> · New</span> : null}
        </div>
        <div className={s.canDetail}>{a.detail}</div>
        {children}
      </div>
    </li>
  );
}
