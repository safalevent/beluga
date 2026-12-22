import { useState } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { Button, IconButton } from '../../components/ui.js';
import { Sheet } from '../../dialogs/native/parts.js';
import { AtHome } from '../../lib/beluga.js';
import { FactoryModelServers } from '../item/FactoryModels.js';
import { LIMIT_PRESETS, autoLimits, presetOf } from './page-model.js';
import { MailboxSheet } from './mailbox.js';
import { FactoryAccounts } from './accounts.js';
import { runnerLine } from './own-sign-out.js';
import { RepairSheet } from './repair-sheet.js';
import { SetupSheet } from './setup.js';
import { UpdateSheet } from './update-sheet.js';
import { UpkeepSheet } from './upkeep.js';
import { useFactoryCall } from './use-factory-call.js';
import { FactorySaidLine } from './said.js';
import s from '../../dialogs/settings.module.css';
import p from './page.module.css';

/**
 * The sheets behind the factory page's ••• (BLG-1528): for admins, Rename, Queue Limits and Its Own
 * Models; for everyone, Accounts (yours there and the factory's own).
 */

export type FactorySheet = 'rename' | 'limits' | 'runners' | 'signIns' | 'upkeep' | 'setup' | 'mailbox' | 'update' | 'repair';

export function FactorySheets({ factory, sheet, close }: { readonly factory: FactoryView; readonly sheet: FactorySheet; readonly close: () => void }) {
  switch (sheet) {
    case 'rename':
      return <RenameSheet factory={factory} close={close} />;
    case 'limits':
      return <LimitsSheet factory={factory} close={close} />;
    case 'runners':
      return <RunnersSheet factory={factory} close={close} />;
    case 'upkeep':
      return <UpkeepSheet factory={factory} close={close} />;
    case 'update':
      return <UpdateSheet factory={factory} close={close} />;
    case 'repair':
      // Its terminal runs on this computer, whatever computer's page is open behind Settings.
      return (
        <AtHome>
          <RepairSheet factory={factory} close={close} />
        </AtHome>
      );
    case 'setup':
      return <SetupSheet factory={factory} close={close} />;
    case 'mailbox':
      return <MailboxSheet factory={factory} close={close} />;
    case 'signIns':
      return (
        <Sheet title={`Accounts on ${factory.name}`} subtitle="Work there runs with your own sign-in or the factory’s own. Each says which account it is." icon="key" close={close}>
          <FactoryAccounts factory={factory} />
        </Sheet>
      );
  }
}

function RenameSheet({ factory, close }: { readonly factory: FactoryView; readonly close: () => void }) {
  const call = useFactoryCall();
  const [name, setName] = useState(factory.name);
  const save = (): void => {
    const next = name.trim();
    if (next && next !== factory.name) void call('factory.rename', [factory.id, next]);
    close();
  };
  return (
    <Sheet
      title="Rename the Factory"
      subtitle="Every member sees the new name."
      icon="pencil"
      close={close}
      onReturn={save}
      footer={
        <>
          <span />
          <Button variant="primary" disabled={!name.trim()} onClick={save}>
            Rename
          </Button>
        </>
      }
    >
      <input className={s.text} aria-label="Name" value={name} maxLength={80} autoFocus onChange={(e) => setName(e.target.value)} />
    </Sheet>
  );
}

/** The most the sliders offer. */
const MOST_AT_ONCE = 16;

function LimitsSheet({ factory, close }: { readonly factory: FactoryView; readonly close: () => void }) {
  const call = useFactoryCall();
  const [limits, setLimits] = useState(factory.limits);
  const preset = presetOf(limits);
  const auto = autoLimits(limits);
  // A number picked here is pinned: without its mode the factory would keep finding its own.
  const most = auto ? MOST_AT_ONCE : limits.running;
  const save = (): void => {
    void call('factory.queue.limits', [factory.id, limits], `Saved: ${auto ? 'Beluga finds how much runs at once' : `up to ${limits.running} at once`} on ${factory.name}.`);
    close();
  };
  return (
    <Sheet
      title="How Much Runs at Once"
      subtitle={`More waits in the queue when ${factory.name} is full.`}
      icon="gauge"
      close={close}
      footer={
        <>
          <span />
          <Button variant="primary" onClick={save}>
            Save
          </Button>
        </>
      }
    >
      <div className={p.stack}>
        <div className={p.presets} role="radiogroup" aria-label="Presets">
          <label className={p.preset}>
            <input type="radio" name="limits" checked={auto} onChange={() => setLimits({ ...limits, mode: 'auto' })} />
            <span className={p.rowText}>
              <span>Automatic</span>
              <span className={p.dim}>Beluga finds the number that keeps {factory.name} fast.</span>
            </span>
          </label>
          {LIMIT_PRESETS.map((x) => (
            <label key={x.id} className={p.preset}>
              <input type="radio" name="limits" checked={preset === x.id} onChange={() => setLimits({ running: x.running, perMember: x.perMember, mode: 'pinned' })} />
              <span className={p.rowText}>
                <span>{x.label}</span>
                <span className={p.dim}>{x.detail}</span>
              </span>
            </label>
          ))}
        </div>
        <label className={p.slider}>
          <span>Runs at once</span>
          <input type="range" min={1} max={MOST_AT_ONCE} value={limits.running} onChange={(e) => setLimits({ running: Number(e.target.value), perMember: Math.min(limits.perMember, Number(e.target.value)), mode: 'pinned' })} />
          <span>{auto ? `${limits.running} now` : limits.running}</span>
        </label>
        <label className={p.slider}>
          <span>For each person</span>
          <input type="range" min={1} max={most} value={Math.min(limits.perMember, most)} onChange={(e) => setLimits({ ...limits, perMember: Number(e.target.value) })} />
          <span>{Math.min(limits.perMember, most)}</span>
        </label>
      </div>
    </Sheet>
  );
}

function RunnersSheet({ factory, close }: { readonly factory: FactoryView; readonly close: () => void }) {
  const call = useFactoryCall();
  const [endpoint, setEndpoint] = useState('http://127.0.0.1:11434');
  const [model, setModel] = useState('');
  const addLocal = (): void => {
    if (!endpoint.trim() || !model.trim()) return;
    void call('factory.runners.add', [factory.id, { kind: 'local', endpoint: endpoint.trim(), model: model.trim() }], `${model.trim()} runs on ${factory.name} now.`);
    setModel('');
  };
  return (
    <Sheet title={`${factory.name}’s Own Models`} subtitle="What anyone’s work there can run with besides an account. Accounts are in Accounts." icon="key" close={close} wide>
      <div className={p.stack}>
        <FactorySaidLine factory={factory.id} />
        <div className={p.list} role="list" aria-label="Runners">
          {factory.runners.length ? (
            factory.runners.map((r) => (
              <div key={r.id} className={p.row} role="listitem">
                <span className={p.rowText}>
                  <span className={p.rowTitle}>{r.label}</span>
                  <span className={p.dim}>{runnerLine(r)}</span>
                </span>
                {r.kind === 'subscription' ? null : <IconButton icon="x" label={`Remove ${r.label}`} onClick={() => void call('factory.runners.remove', [factory.id, r.id], `Removed ${r.label}.`)} />}
              </div>
            ))
          ) : (
            <div className={p.empty}>None yet: work there runs with each person’s own sign-in.</div>
          )}
        </div>
        <div className={p.sectionTitle}>Model servers found on {factory.name}</div>
        <FactoryModelServers factory={factory} />
        <div className={p.sectionTitle}>Add a local model on {factory.name}</div>
        <div className={p.line}>
          <input className={s.text} aria-label="Endpoint" placeholder="http://127.0.0.1:11434" value={endpoint} onChange={(e) => setEndpoint(e.target.value)} />
          <input className={s.text} aria-label="Model" placeholder="qwen3-coder:30b" value={model} onChange={(e) => setModel(e.target.value)} />
          <Button disabled={!endpoint.trim() || !model.trim()} onClick={addLocal}>
            Add Endpoint
          </Button>
        </div>
      </div>
    </Sheet>
  );
}
