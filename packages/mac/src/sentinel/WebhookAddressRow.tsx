import { type ReactNode, useEffect, useState } from 'react';
import { type AddressChoice, type AddressKind, type AddressWays, OWN_PORT, cleanBase } from '@beluga/core/sentinel/webhook-ways.js';
import { TextInput } from '../components/FormSheet.js';
import { Icon } from '../components/Icon.js';
import { Button, Segmented } from '../components/ui.js';
import { toast, useApi, useBeluga } from '../lib/beluga.js';
import { copyText } from '../lib/copy.js';
import { ADDRESS_WAYS } from './sentinel-model.js';
import s from './sentinel.module.css';

const KINDS = Object.keys(ADDRESS_WAYS) as AddressKind[];
const said = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Which address webhooks have on this computer (docs/sentinel.md §1): one line that says so, and
 * behind Change… the other ways, each as steps to follow. One choice for all webhook whales here.
 */
export function WebhookAddressRow({ id, way, onChanged }: { id: string; way: AddressKind; onChanged: () => void }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <div className={s.controlRow}>
        <span className={s.heardFrom} data-testid="webhook-way">
          <Icon name="globe" size={12} />
          {ADDRESS_WAYS[way].line}
        </span>
        <span className={s.grow} />
        <Button size="small" variant="quiet" aria-expanded={open} onClick={() => setOpen(!open)}>
          {open ? 'Close' : 'Change Address…'}
        </Button>
      </div>
      {open ? (
        <Ways
          id={id}
          onUsed={() => {
            setOpen(false);
            onChanged();
          }}
        />
      ) : null}
    </>
  );
}

function Ways({ id, onUsed }: { id: string; onUsed: () => void }) {
  const api = useApi();
  const { client } = useBeluga();
  const [ways, setWays] = useState<AddressWays>();
  const [why, setWhy] = useState<string>();
  const [kind, setKind] = useState<AddressKind>('quick');
  const [url, setUrl] = useState('');
  const [port, setPort] = useState(String(OWN_PORT));
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    let alive = true;
    api.sentinel.webhookAddress(id).then(
      (w) => {
        if (!alive) return;
        setWays(w);
        setKind(w.choice.kind);
        if ('url' in w.choice) setUrl(w.choice.url);
        if (w.choice.kind === 'own') setPort(String(w.choice.port));
      },
      (err: unknown) => alive && setWhy(said(err)),
    );
    return () => {
      alive = false;
    };
  }, [id]);
  if (why) return <span className={s.hintLine}>{why}</span>;
  if (!ways) return <span className={s.hintLine}>Looking…</span>;
  const base = cleanBase(url);
  const local = Number(port);
  const portOk = Number.isInteger(local) && local >= 1024 && local <= 65_535;
  const choice: AddressChoice | undefined = kind === 'ngrok' ? (base ? { kind, url: base } : undefined) : kind === 'own' ? (base && portOk ? { kind, url: base, port: local } : undefined) : { kind };
  const use = async (): Promise<void> => {
    if (!choice) return;
    setBusy(true);
    try {
      await api.sentinel.webhookAddressSet(id, choice);
      toast(client, 'Beluga checks the new address: copy it when it shows', 'success');
      onUsed();
    } catch (err) {
      toast(client, said(err), 'error');
    } finally {
      setBusy(false);
    }
  };
  const address = (label: string, placeholder: string): ReactNode => <TextInput value={url} onChange={setUrl} mono placeholder={placeholder} aria-label={label} invalid={url !== '' && !base} />;
  return (
    <>
      <div className={s.controlRow}>
        <span className={s.controlLabel}>Address</span>
        <Segmented<AddressKind> size="small" label="Address" value={kind} options={KINDS.map((k) => ({ value: k, label: ADDRESS_WAYS[k].label, hint: ADDRESS_WAYS[k].line }))} onChange={setKind} />
      </div>
      <ol className={s.connect} aria-label="How to use this address">
        {kind === 'quick' ? <li>Nothing to do. After Beluga restarts, copy the new address</li> : null}
        {kind === 'tailscale' ? (
          <>
            <li>{ways.tailscale.name ? `This computer is ${ways.tailscale.name}` : ways.tailscale.why}</li>
            <li>Use it: Beluga runs tailscale funnel for the path /hook only, on a port Tailscale serves nothing else on</li>
            <li>If Funnel isn’t allowed on your tailnet yet, a link to allow it shows here</li>
          </>
        ) : null}
        {kind === 'ngrok' ? (
          <>
            <li>Install ngrok 3 on this computer, and sign in to it</li>
            <li data-wide>
              <span>Paste your domain. Your ngrok dashboard lists it under Domains, and a free account has one</span>
              {address('Your ngrok domain', 'https://your-name.ngrok-free.dev')}
            </li>
          </>
        ) : null}
        {kind === 'own' ? (
          <>
            <li>
              <span>Point your Cloudflare tunnel or reverse proxy at http://127.0.0.1:</span>
              <TextInput value={port} onChange={setPort} mono inputMode="numeric" aria-label="Local port" className={s.shortField ?? ''} invalid={!portOk} />
              <Button size="small" icon="copy" disabled={!portOk} onClick={() => void copyText(`http://127.0.0.1:${local}`).then(() => toast(client, 'Copied the local address', 'success'))}>
                Copy
              </Button>
            </li>
            <li data-wide>
              <span>Give its public address</span>
              {address('Public address', 'https://hooks.example.com')}
            </li>
          </>
        ) : null}
      </ol>
      <div className={s.controlRow}>
        <span className={s.hintLine}>For every webhook whale on this computer. What you connected before needs the new address.</span>
        <span className={s.grow} />
        <Button size="small" variant="primary" disabled={!choice || busy || (kind === 'tailscale' && !ways.tailscale.name)} onClick={() => void use()}>
          Use This Address
        </Button>
      </div>
    </>
  );
}
