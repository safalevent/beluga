import { type RefObject, useEffect, useRef, useState } from 'react';
import type { DockerChoice, Fate, Leaving } from '@beluga/shared/docker-choice.js';
import type { LeavePreview } from '@beluga/workspaces/leftovers.js';
import { Checkbox } from '../../components/Alert.js';
import { Icon } from '../../components/Icon.js';
import { Select } from '../../components/Select.js';
import { openExternal } from '../../lib/system.js';
import { count } from './pick.js';
import s from './what-closes.module.css';

/** What is picked for each worktree or chat the dialog is about, asked for once it goes. */
export type DockerPicks = RefObject<Map<string, (leaving: Leaving) => DockerChoice>>;
export const useDockerPicks = (): DockerPicks => useRef(new Map());

const FATES: ReadonlyArray<{ value: Fate; label: string }> = [
  { value: 'keep', label: 'Keep' },
  { value: 'stop', label: 'Stop' },
  { value: 'remove', label: 'Remove' },
];

/**
 * What it has in Docker, in the Archive and Delete dialogs (BLG-1839): each container with what happens
 * to it, and on a delete the volumes that are its alone, each kept unless ticked. One that others use
 * starts on Keep and says why.
 */
export function DockerCloses({ id, open, action, name, picks }: { id: string; open: LeavePreview; action: Leaving; /** Whose they are, when it isn't the one the dialog is about. */ name?: string; picks: DockerPicks }) {
  const [picked, setPicked] = useState<Readonly<Record<string, Fate>>>({});
  const [volumes, setVolumes] = useState<readonly string[]>([]);
  const [remember, setRemember] = useState(false);
  const fateOf = (c: LeavePreview['containers'][number], leaving: Leaving): Fate => picked[c.id] ?? c.fate[leaving];
  useEffect(() => {
    if (!open.containers.length && !open.volumes.length) return;
    picks.current.set(id, (leaving) => ({
      containers: Object.fromEntries(open.containers.map((c) => [c.id, fateOf(c, leaving)])),
      volumes: leaving === 'delete' ? [...volumes] : [],
      ...(remember ? { remember: leaving } : {}),
    }));
    return () => void picks.current.delete(id);
  }, [id, open, picked, volumes, remember]);
  if (!open.containers.length && !(action === 'delete' && open.volumes.length)) return null;
  const own = open.containers.filter((c) => c.standing === 'own');
  const going = open.containers.filter((c) => fateOf(c, action) !== 'keep').length;
  return (
    <section className={s.closes} aria-label={name ? `Docker in ${name}` : 'Docker'}>
      <div className={s.head}>
        <Icon name="container" size={13} className={s.headIcon} />
        <span className={s.headText}>
          <strong>Docker</strong>
          {name ? ` in ${name}` : ''}: {going ? `${count(going, 'container')} of ${open.containers.length} stopped or removed` : open.containers.length ? 'every container stays' : 'volumes it leaves'}
        </span>
      </div>
      {open.containers.length ? (
        <ul className={s.list}>
          {open.containers.map((c) => {
            const detail = c.why ?? [c.image, c.running ? undefined : 'stopped'].filter(Boolean).join(' · ');
            return (
              <li key={c.id} className={s.row}>
                <span className={s.text}>
                  <span className={s.name}>{c.service ?? c.name}</span>
                  <span className={c.why ? s.why : s.detail} title={`${c.name} · ${c.image}`}>
                    {c.standing === 'shared' ? `Shared: ${detail}` : c.standing === 'unknown' ? `Not sure: ${detail}` : detail}
                  </span>
                </span>
                {c.ports.map((port) => (
                  <button key={port} type="button" className={s.port} title={`Open http://localhost:${port} in your browser`} onClick={() => void openExternal(`http://localhost:${port}`)}>
                    :{port}
                    <Icon name="external" size={10} />
                  </button>
                ))}
                <Select<Fate> size="small" label={`What happens to ${c.service ?? c.name}`} value={fateOf(c, action)} options={FATES} onChange={(v) => setPicked({ ...picked, [c.id]: v })} />
              </li>
            );
          })}
        </ul>
      ) : null}
      {action === 'delete' && open.volumes.length ? (
        <div className={s.volumes}>
          <p className={s.volumesHead}>Volumes stay, with their data, unless you tick them:</p>
          {open.volumes.map((v) => (
            <Checkbox key={v.name} checked={volumes.includes(v.name)} onChange={(on) => setVolumes(on ? [...volumes, v.name] : volumes.filter((x) => x !== v.name))} label={`Delete ${v.label}`} />
          ))}
        </div>
      ) : null}
      {own.length ? (
        <div className={s.volumes}>
          <Checkbox checked={remember} onChange={setRemember} label="Remember for this project" detail={`Each ${action} does the same from now on. Volumes are always asked about`} />
        </div>
      ) : null}
    </section>
  );
}
