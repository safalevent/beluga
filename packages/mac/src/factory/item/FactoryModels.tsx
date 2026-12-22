import { useState, useSyncExternalStore } from 'react';
import type { FactoryView, ModelServer, RunsWith } from '@beluga/shared/factory.js';
import type { PickerGroup } from '@beluga/shared/agent-picker.js';
import { Icon } from '../../components/Icon.js';
import { Button, IconButton, cx } from '../../components/ui.js';
import { ModelList } from '../../chat/ModelList.js';
import { useApp } from '../../lib/beluga.js';
import { openExternal } from '../../lib/system.js';
import { PersonAvatar } from '../../network/Avatars.js';
import { AGENT_OF, type AccountGroup, accountGroups, accountWords, localRows } from './account-model.js';
import { chosenChoice, keyOf, runsWithChoices } from './runs-with-model.js';
import { keepPick, readPick, subscribePick } from './runs-with-pick.js';
import { useFactoryCall } from '../page/use-factory-call.js';
import { useFactoryItem, useItemRunsWith } from './use-factory-item.js';
import s from '../../chat/picker.module.css';

/**
 * The model selector on a factory (BLG-1589): the shown agent's models under each account they'd use
 * there (Mine, the factory's own), and the factory's local models as one more entry of the rail.
 * Picking a row picks its model and its account together; a greyed group says why, with Accounts…
 * (yours there and the factory's own, page/accounts.tsx) where your sign-in is what's missing.
 */

/** What the page's chat or worktree there runs with; for new work, the account picked for it (kept per factory on this Mac). */
export function useFactoryAccount(factory: FactoryView | undefined): RunsWith | undefined {
  const stored = useSyncExternalStore(subscribePick, () => (factory ? readPick(factory.id) : null));
  const own = useItemRunsWith();
  return factory ? (own ?? chosenChoice(runsWithChoices(factory), stored)?.runsWith) : undefined;
}

/**
 * The picked row, and what picking another does: a chat or worktree there goes on with it from its
 * next message, with its conversation (BLG-1729); on a page for new work it is kept for that.
 */
function useAccountPick(factory: FactoryView): { readonly chosen: string | undefined; readonly pick: (row: AccountGroup) => void } {
  const now = useFactoryAccount(factory);
  const here = useFactoryItem();
  const call = useFactoryCall();
  const chosen = now && keyOf(now);
  return {
    chosen,
    pick: (row) => {
      if (!here) return keepPick(factory.id, row.key);
      if (row.key !== chosen) void call('factory.takeOver', [factory.id, here.item.item.id, row.runsWith]);
    },
  };
}

/** The rail's entry for its local models: a runtime id no agent has. */
export const LOCAL_RAIL = 'factory-local';

/** An agent's models under each account on the factory. */
export function FactoryAccountModels({ factory, group, onPick, onSignIn }: { readonly factory: FactoryView; readonly group: PickerGroup; readonly onPick: (value: string) => void; readonly onSignIn: () => void }) {
  const { chosen, pick } = useAccountPick(factory);
  const agent = AGENT_OF[group.runtime];
  if (!agent) return <ModelList group={group} onPick={onPick} />;
  return (
    <div className={s.accounts} data-factory-accounts={factory.id}>
      {accountGroups(factory, agent).map((g) => (
        <AccountSection key={g.key} factory={factory} account={g} group={group} on={g.key === chosen} onPick={(value) => (pick(g), onPick(value))} onSignIn={onSignIn} />
      ))}
    </div>
  );
}

function AccountSection({ factory, account, group, on, onPick, onSignIn }: { readonly factory: FactoryView; readonly account: AccountGroup; readonly group: PickerGroup; readonly on: boolean; readonly onPick: (value: string) => void; readonly onSignIn: () => void }) {
  const models = group.models.map((m) => ({ ...m, on: on && m.on, ...(account.why ? { why: account.why } : {}) }));
  return (
    <div className={s.section} role="group" aria-label={account.label} data-account={account.key} data-account-off={account.why ? '' : undefined}>
      <div className={s.sectionHead}>
        {account.account === 'mine' ? <MyMark /> : <Icon name="factory" size={11} />} {account.label}
        {account.why ? <span className={s.modelDesc}> · {account.why}</span> : null}
        {account.signIn ? (
          <button type="button" className={s.addLink} onClick={onSignIn}>
            Accounts…
          </button>
        ) : null}
      </div>
      {account.why ? null : <ModelList group={{ ...group, models }} onPick={onPick} />}
    </div>
  );
}

/** The factory's local models: one row each; picking one is the model and the account at once. */
export function FactoryLocalModels({ factory, onPicked }: { readonly factory: FactoryView; readonly onPicked: () => void }) {
  const { chosen, pick } = useAccountPick(factory);
  const rows = localRows(factory);
  return (
    <div className={s.models} role="radiogroup" aria-label={`Local models on ${factory.name}`} data-factory-local={factory.id}>
      <div className={s.sectionHead}>
        <Icon name="factory" size={11} /> On {factory.name}
      </div>
      {rows.length ? (
        rows.map((r) => (
          <button key={r.key} type="button" role="radio" aria-checked={r.key === chosen} disabled={Boolean(r.why)} className={cx(s.model, r.key === chosen && s.modelOn, r.why && s.modelOff)} onClick={() => (pick(r), onPicked())}>
            <span className={s.radio}>{r.key === chosen ? <Icon name="check" size={9} /> : null}</span>
            <span className={s.modelName}>{r.label}</span>
            <span className={s.modelDesc} title={r.why ?? r.note}>{r.why ?? r.note ?? `Runs on ${factory.name}’s own computer`}</span>
          </button>
        ))
      ) : (
        <div className={s.why}>{factory.name} has no local models. Start Ollama or a model server there: Beluga finds it by itself.</div>
      )}
    </div>
  );
}

/** Your avatar, as small as the selector's icons. */
function MyMark() {
  const self = useApp((st) => st.network.self);
  return self ? <PersonAvatar name={self.name || 'You'} id={self.peerId} size={12} /> : <Icon name="person" size={11} />;
}

/** The chip's account (BLG-1647): your avatar or the factory's mark, and which account it is by name; the whole in its tooltip. */
export function AccountMark({ factory, runsWith, named = true }: { readonly factory: FactoryView; readonly runsWith: RunsWith | undefined; readonly named?: boolean }) {
  const words = accountWords(factory, runsWith);
  if (!words) return null;
  return (
    <span title={words.words} aria-label={words.words} data-account-mark={words.mine ? 'mine' : 'factory'} style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}>
      {words.mine ? <MyMark /> : <Icon name="factory" size={11} />}
      {named ? <span className={s.chipText}>{words.name}</span> : null}
    </span>
  );
}

/** How a found server reads in its admins' list. */
export function serverLine(server: ModelServer): string {
  if (server.lucebox && server.needsKey && !server.hasKey) return 'Lucebox · Not connected yet';
  if (server.why) return `Lucebox · ${server.why}`;
  const what = server.lucebox ? 'Lucebox' : server.kind === 'ollama' ? 'Ollama' : server.engine ? 'Lucebox’s engine' : 'OpenAI-compatible';
  if (server.needsKey) return `${what} · ${server.hasKey ? 'Its key was refused' : 'Needs a key'}`;
  const n = server.models.length;
  return `${what} · ${n === 1 ? '1 model' : `${n} models`}`;
}

/**
 * The model servers a factory found by itself on its own computer (BLG-1642), for its admins: a key
 * field for one that needs a key (kept there as a secret, never shown again), and a port to look at.
 */
export function FactoryModelServers({ factory }: { readonly factory: FactoryView }) {
  const call = useFactoryCall();
  const [port, setPort] = useState('');
  const servers = factory.modelServers ?? [];
  const portNumber = Number(port);
  const portOk = Number.isInteger(portNumber) && portNumber > 0 && portNumber < 65536;
  return (
    <div className={s.models} data-model-servers={factory.id}>
      {servers.length ? (
        servers.map((server) => <ServerRow key={server.port} factory={factory} server={server} />)
      ) : (
        <div className={s.why}>None found yet. Beluga looks for Ollama and model servers on {factory.name} every few minutes.</div>
      )}
      <div className={s.sectionHead}>
        <input className={s.modelName} inputMode="numeric" aria-label="Port" placeholder="Another port, like 8090" value={port} onChange={(e) => setPort(e.target.value.replace(/\D/g, '').slice(0, 5))} />
        <Button disabled={!portOk} onClick={() => (void call('factory.runners.add', [factory.id, { kind: 'server', port: portNumber }], `${factory.name} looks at port ${portNumber} now.`), setPort(''))}>
          Look There
        </Button>
      </div>
    </div>
  );
}

/** A Lucebox's one step to connect it, or, once connected, where its models are started and stopped: always its own panel. */
function LuceboxLine({ factory, server }: { readonly factory: FactoryView; readonly server: ModelServer }) {
  const { panel } = server;
  return (
    <div className={s.why}>
      {server.needsKey
        ? `Connect it: in the Lucebox panel, open Advanced options › Private API, copy the API key and save it here. Until then, work on ${factory.name} goes around Lucebox’s own entrance.`
        : 'Start, stop and change its models in the Lucebox panel. Beluga uses the ones that run.'}{' '}
      {panel ? (
        <button type="button" className={s.addLink} title={panel} onClick={() => void openExternal(panel)}>
          Open Lucebox Panel
        </button>
      ) : null}{' '}
      If it doesn’t open, reach port 7744 of {factory.name} through SSH, at localhost:7744.
    </div>
  );
}

function ServerRow({ factory, server }: { readonly factory: FactoryView; readonly server: ModelServer }) {
  const call = useFactoryCall();
  const [key, setKey] = useState('');
  return (
    <div className={s.section} role="group" aria-label={`Port ${server.port}`} data-server-port={server.port} data-needs-key={server.needsKey ? '' : undefined}>
      <div className={s.sectionHead}>
        <Icon name="factory" size={11} /> Port {server.port}
        <span className={s.modelDesc}> · {serverLine(server)}</span>
        {server.named || server.hasKey ? <IconButton icon="x" label={`Forget port ${server.port}`} onClick={() => void call('factory.runners.remove', [factory.id, `server-${server.port}`], `Forgot port ${server.port}.`)} /> : null}
      </div>
      {server.lucebox ? <LuceboxLine factory={factory} server={server} /> : null}
      {server.needsKey ? (
        <div className={s.sectionHead}>
          <input className={s.modelName} type="password" autoComplete="off" aria-label={`Key for port ${server.port}`} placeholder={server.lucebox ? 'Lucebox’s API key' : 'Its key (kept on the factory, never shown again)'} value={key} onChange={(e) => setKey(e.target.value)} />
          <Button disabled={!key.trim()} onClick={() => (void call('factory.runners.add', [factory.id, { kind: 'server', port: server.port, key: key.trim() }], `Saved the key for port ${server.port}.`), setKey(''))}>
            Save Key
          </Button>
        </div>
      ) : null}
    </div>
  );
}
