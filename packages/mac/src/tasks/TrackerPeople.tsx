import { useEffect, useMemo, useState } from 'react';
import { PROVIDER_INFO, type ProjectSync } from '@beluga/core/board/model.js';
import { teammatesOf } from '@beluga/core/team/model.js';
import { FormSheet, TextInput } from '../components/FormSheet.js';
import { Icon } from '../components/Icon.js';
import { Avatar, Button } from '../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { copyText } from '../lib/copy.js';
import { sameDeep } from '../lib/stable.js';
import { errorText, quietly } from '../network/use-net.js';
import s from './SyncSheet.module.css';
import { TrackerLogo } from './TrackerLogo.js';

interface Person {
  readonly id: string;
  readonly name: string;
}

/** Past this many people, a box to find one. */
const FIND_FROM = 8;
const plain = (name: string): string => name.trim().toLowerCase();

/**
 * Who's on the tracker's team or project (BLG-1944), to bring them to Beluga: Copy Invite makes a
 * one-time friend link for that person, and you send it to them yourself. Nothing is written in the
 * tracker. Once they're a friend and sync the same project, the offer to team up shows by itself.
 * The tracker and Beluga only share names: a teammate with the same name is left out, and a friend
 * with it is said to be one, never hidden (two people can share a name).
 */
export function TrackerPeople({ projectId, sync, onBack }: { projectId: string; sync: ProjectSync; onBack: () => void }) {
  const api = useApi();
  const { client } = useBeluga();
  const mates = useApp((st) => teammatesOf(st.team, projectId).map((m) => plain(m.name)), sameDeep);
  const friends = useApp((st) => st.network.friends.map((f) => plain(f.name)), sameDeep);
  const [people, setPeople] = useState<readonly Person[]>();
  const [error, setError] = useState<string>();
  const [find, setFind] = useState('');
  const [busy, setBusy] = useState<string>();
  const [invited, setInvited] = useState<ReadonlySet<string>>(new Set());
  const label = PROVIDER_INFO[sync.provider].label;
  useEffect(() => {
    let on = true;
    void api.board.syncPeople(projectId).then(
      (r) => {
        if (!on) return;
        if (r.ok) setPeople(r.people);
        else setError(r.error);
      },
      (err: unknown) => on && setError(errorText(err)),
    );
    return () => {
      on = false;
    };
  }, [api, projectId]);
  const others = useMemo(() => (people ?? []).filter((p) => !mates.includes(plain(p.name))), [people, mates]);
  const shown = others.filter((p) => plain(p.name).includes(plain(find)));
  const invite = async (p: Person): Promise<void> => {
    setBusy(p.id);
    try {
      const made = await quietly(client, client.api.network['friends.invite']());
      await copyText(made.link);
      setInvited((was) => new Set([...was, p.id]));
      toast(client, `Copied an invite link for ${p.name}`, 'success');
    } catch (err) {
      toast(client, errorText(err), 'error');
    } finally {
      setBusy(undefined);
    }
  };
  return (
    <FormSheet
      title={`Invite people from ${sync.team}`}
      mark={<TrackerLogo provider={sync.provider} size={20} />}
      intro={`Copy a link for each person and send it to them. It works once, and makes you friends. When they sync ${sync.team} too, Beluga offers you both to team up. Nothing is posted in ${label}.`}
      submitLabel="Done"
      hideSubmit
      cancelLabel="Back"
      width={480}
      onSubmit={() => undefined}
      onCancel={onBack}
    >
      {error ? (
        <div className={s.problem} role="status">
          <Icon name="alert" size={13} />
          <span>{error}</span>
        </div>
      ) : !people ? (
        <div className={s.note} role="status">
          Asking {label} who is on {sync.team}…
        </div>
      ) : !others.length ? (
        <div className={s.note}>{people.length ? 'Everyone here is on your team already.' : `Nobody else is on ${sync.team} in ${label}.`}</div>
      ) : (
        <>
          {others.length >= FIND_FROM ? <TextInput id="tracker-find" placeholder="Find someone" value={find} onChange={setFind} /> : null}
          <ul className={s.people} aria-label={`People on ${sync.team}`}>
            {shown.map((p) => (
              <li key={p.id} className={s.person}>
                <Avatar name={p.name} id={p.id} size={26} />
                <span className={s.personWho}>
                  <span className={s.personName} translate="no">
                    {p.name}
                  </span>
                  {invited.has(p.id) ? <span className={s.personSub}>Link copied: send it to them</span> : friends.includes(plain(p.name)) ? <span className={s.personSub}>You have a friend with this name</span> : null}
                </span>
                <Button size="small" icon={invited.has(p.id) ? 'check' : 'link'} disabled={busy !== undefined} aria-label={`Copy an invite link for ${p.name}`} onClick={() => void invite(p)}>
                  {invited.has(p.id) ? 'Copy Another' : 'Copy Invite'}
                </Button>
              </li>
            ))}
            {shown.length ? null : <li className={s.note}>No one by that name</li>}
          </ul>
        </>
      )}
    </FormSheet>
  );
}
