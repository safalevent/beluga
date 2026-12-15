import { useState } from 'react';
import { type TeamEnvKeyRef, type TeamEnvWant, wantPlace, wantedKeys } from '@beluga/shared/team-env.js';
import { Alert, Checkbox } from '../../components/Alert.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { sameDeep } from '../../lib/stable.js';
import s from './team-env-pick.module.css';

const refId = (path: string, key: string): string => `${path}\0${key}`;
const refsOf = (wants: readonly TeamEnvWant[]): TeamEnvKeyRef[] => wants.flatMap((w) => w.keys.map((key) => ({ path: w.path, key })));
const keys = (n: number): string => (n === 1 ? '1 Key' : `${n} Keys`);
const message = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * A teammate's ask for env keys, or an offer to ask one for keys this Mac lacks (BLG-1363): every
 * name, file by file, all ticked. You untick what shouldn't go (or what you don't want), then Send
 * or Ask. Names only: a value is never on a screen.
 */
export function TeamEnvPickSheet({ mode, id, close }: { mode: 'ask' | 'offer'; id: string; close: () => void }) {
  const api = useApi();
  const { client } = useBeluga();
  const item = useApp((st) => (mode === 'ask' ? st.team.envAsks : st.team.envOffers)?.find((x) => x.id === id), sameDeep);
  const [ticked, setTicked] = useState<ReadonlySet<string>>(() => new Set(refsOf(item?.wants ?? []).map((r) => refId(r.path, r.key))));
  const [always, setAlways] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!item) {
    return <Alert icon="check" tone="info" title="Already answered" message={<p>This was answered here or on another of your devices.</p>} confirm={{ label: 'OK', onClick: close }} cancel={false} onCancel={close} />;
  }
  const all = refsOf(item.wants);
  const picked = all.filter((r) => ticked.has(refId(r.path, r.key)));
  const toggle = (ids: readonly string[], on: boolean): void => setTicked((t) => (on ? new Set([...t, ...ids]) : new Set([...t].filter((x) => !ids.includes(x)))));
  const run = (p: Promise<unknown>, done: string | undefined): void => {
    setBusy(true);
    void p.then(
      () => {
        if (done) toast(client, done, 'success');
        close();
      },
      (err: unknown) => {
        setBusy(false);
        toast(client, message(err), 'error');
      },
    );
  };
  const ask = mode === 'ask';
  const confirm = ask
    ? {
        label: picked.length ? `Send ${keys(picked.length)}` : 'Send',
        onClick: () =>
          run(
            api.team.envDecide(id, always ? 'always' : 'once', picked).then((r) => toast(client, r.waiting ? `They go to ${item.name} when their computer is back` : `Sent ${keys(r.sent).toLowerCase()} to ${item.name}`, 'success')),
            undefined,
          ),
      }
    : { label: picked.length ? `Ask for ${keys(picked.length)}` : 'Ask', onClick: () => run(api.team.envOfferAsk(id, picked), `Asked ${item.name} for ${keys(picked.length).toLowerCase()}`) };
  const everything = picked.length === all.length;
  return (
    <Alert
      wide
      icon="lock"
      tone="info"
      title={ask ? `Send env keys to ${item.name}?` : `Ask ${item.name} for env keys?`}
      message={
        ask ? (
          <p>
            {item.name}’s computer lacks {wantedKeys(item.wants) === 1 ? 'this key' : 'these keys'} for <strong>{item.projectName}</strong>. Tick the ones to send. Only the ticked values go, over your encrypted link, and nothing they already have changes.
          </p>
        ) : (
          <p>
            {item.name} has these for <strong>{item.projectName}</strong> and this computer doesn’t. Tick the ones to ask for. {item.name} sees the names and chooses what to send. Keys you leave out aren’t offered again.
          </p>
        )
      }
      confirm={{ ...confirm, disabled: busy || !picked.length }}
      alternative={{ label: ask ? 'Don’t Send' : 'Not Now', disabled: busy, onClick: () => run(ask ? api.team.envDecide(id, 'never') : api.team.envOfferSkip(id), undefined) }}
      cancel="Later"
      onCancel={close}
    >
      <div className={s.head}>
        <span className={s.count}>
          {picked.length} of {all.length} ticked
        </span>
        <button type="button" className={s.all} onClick={() => toggle(all.map((r) => refId(r.path, r.key)), !everything)}>
          {everything ? 'Untick All' : 'Tick All'}
        </button>
      </div>
      <div className={s.list} role="group" aria-label={ask ? 'Keys to send' : 'Keys to ask for'}>
        {item.wants.map((w) => (
          <div key={w.path} className={s.file}>
            <div className={s.place}>{wantPlace(w)}</div>
            {w.keys.map((k) => (
              <Checkbox key={k} checked={ticked.has(refId(w.path, k))} onChange={(on) => toggle([refId(w.path, k)], on)} label={<code className={s.key}>{k}</code>} />
            ))}
          </div>
        ))}
      </div>
      {ask ? <Checkbox checked={always} onChange={setAlways} label="From now on, send keys teammates lack without asking" detail="For this project’s team. Ask Each Time in its Environment takes it back." /> : null}
    </Alert>
  );
}
