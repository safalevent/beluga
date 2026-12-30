import { type ReactNode, useEffect, useState } from 'react';
import type { Sentinel, Trigger, WebhookAddress, WebhookTrigger } from '@beluga/core/sentinel/model.js';
import { runsOf } from '@beluga/core/sentinel/model.js';
import { Icon } from '../components/Icon.js';
import { Button, Segmented } from '../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { copyText } from '../lib/copy.js';
import { openSheet } from '../lib/sheets.js';
import { openExternal } from '../lib/system.js';
import { ago } from '../tasks/tasks-model.js';
import { WebhookAddressRow } from './WebhookAddressRow.js';
import { SIGNATURES } from './sentinel-model.js';
import { useSentinelState } from './use-sentinel.js';
import s from './sentinel.module.css';

type From = 'none' | NonNullable<WebhookTrigger['signature']>;

/**
 * Connecting something that posts (docs/sentinel-bots.md): say what it is, and it gives the few
 * steps in order, each with what to copy or open, and says when the first one has come.
 */
export function WebhookFields({ t, item, set, repo }: { t: WebhookTrigger; item: Sentinel; set: (t: Trigger) => void; repo: string | undefined }) {
  const api = useApi();
  const { client } = useBeluga();
  const tunnel = useApp((st) => st.sentinel.webhook);
  const state = useSentinelState();
  const [address, setAddress] = useState<WebhookAddress>();
  const [turn, setTurn] = useState(0);
  useEffect(() => {
    let alive = true;
    api.sentinel.webhookUrl(item.id).then(
      (a) => alive && setAddress(a),
      (err: unknown) => alive && setAddress({ why: err instanceof Error ? err.message : String(err) }),
    );
    return () => {
      alive = false;
    };
  }, [item.id, item.paused, tunnel?.url, tunnel?.ready, tunnel?.why, turn]);
  const copy = (text: string, what: string): void => void copyText(text).then(() => toast(client, `Copied ${what}`, 'success'));
  const rotate = (): void =>
    openSheet({
      kind: 'confirm',
      title: `A new secret for “${item.name}”?`,
      message: 'Its URL and its signing secret change, and the old ones stop working at once: whatever posts to it (GitHub, Stripe) needs the new URL, and GitHub the new secret.',
      confirm: 'Rotate Secret',
      destructive: true,
      run: () =>
        void api.sentinel.rotateSecret(item.id).then(
          (a) => {
            setAddress(a);
            setTurn((n) => n + 1);
            toast(client, 'A new secret: copy the new URL', 'success');
          },
          (err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'),
        ),
    });
  // From here on this is the address it is connected at: when it changes, the whale says so.
  const connected = (): void =>
    void api.sentinel.webhookCopied(item.id).then(
      () => setTurn((n) => n + 1),
      () => undefined,
    );
  const from: From = t.signature ?? 'none';
  const url = address?.url;
  // Tailscale says where to allow Funnel: a click, not an address to type.
  const allow = /https:\/\/login\.tailscale\.com\/\S*[^\s.]/.exec(address?.why ?? '')?.[0];
  // GitHub's form asks for the signing secret, never the one in the URL.
  const secret = address?.signingSecret;
  const last = runsOf(state, item.id).find((r) => r.by === 'event');
  const link = (
    <span className={s.urlRow}>
      <input className={`${s.copyField} selectable`} readOnly value={url ?? ''} placeholder={address?.why ?? 'Looking…'} aria-label="Webhook URL" data-testid="webhook-url" onFocus={(e) => e.currentTarget.select()} onCopy={connected} />
      <Button size="small" icon="copy" disabled={!url} onClick={() => {
          if (!url) return;
          copy(url, 'the webhook URL');
          connected();
        }}>
        Copy
      </Button>
    </span>
  );
  return (
    <>
      <div className={s.controlRow}>
        <span className={s.controlLabel}>Comes from</span>
        <Segmented<From>
          size="small"
          label="Comes from"
          value={from}
          options={SIGNATURES.map((x) => ({ value: x.value, label: x.value === 'none' ? 'Anything' : x.label, hint: x.description }))}
          onChange={(v) => {
            const { signature: _s, ...rest } = t;
            set(v === 'none' ? rest : { ...rest, signature: v });
          }}
        />
      </div>
      {address?.changed && url ? (
        <p className={s.trouble} role="status" data-testid="webhook-moved">
          <Icon name="alert" size={12} />
          <span>Its address changed since you copied it, so nothing reaches it at the old one. Copy the new one, and paste it where the old one is.</span>
        </p>
      ) : null}
      <ol className={s.connect} aria-label="How to connect it">
        {from === 'github' ? (
          <>
            <Step>
              <span>Open {repo ? `${repo}’s` : 'your repository’s'} page for a new webhook</span>
              {repo ? (
                <Button size="small" icon="external" onClick={() => void openExternal(`https://github.com/${repo}/settings/hooks/new`)}>
                  Open
                </Button>
              ) : null}
            </Step>
            <Step wide>
              <span>Paste this as its Payload URL, and choose application/json</span>
              {link}
            </Step>
            <Step>
              <span>Paste this as its Secret, then Add webhook</span>
              <Button size="small" icon="copy" disabled={!secret} onClick={() => secret && copy(secret, 'the secret')}>
                Copy Secret
              </Button>
            </Step>
          </>
        ) : from === 'stripe' ? (
          <>
            <Step>
              <span>Open Stripe’s page for a new endpoint</span>
              <Button size="small" icon="external" onClick={() => void openExternal('https://dashboard.stripe.com/webhooks/create')}>
                Open
              </Button>
            </Step>
            <Step wide>
              <span>Paste this as its URL, and pick the events</span>
              {link}
            </Step>
            <Step>
              <span>Keep its signing secret (whsec_…) in Settings › Environment as STRIPE_WEBHOOK_SECRET</span>
            </Step>
          </>
        ) : (
          <>
            <Step wide>
              <span>Give this address to whatever should wake it: a form, a script, another service</span>
              {link}
            </Step>
            <Step>
              <span>Or try it from a terminal</span>
              <Button size="small" icon="copy" disabled={!url} onClick={() => url && copy(`curl -X POST -H 'content-type: application/json' -d '{"hello":"there"}' '${url}'`, 'a command that posts to it')}>
                Copy a Test
              </Button>
            </Step>
          </>
        )}
      </ol>
      <div className={s.controlRow}>
        <span className={s.heardFrom} data-heard={last ? '' : undefined} role="status">
          <Icon name={last ? 'check' : 'clock'} size={12} />
          {last ? `The last one came ${ago(last.startedAt).toLowerCase()}` : item.paused ? 'It listens once it is turned on' : 'Nothing has come yet. The first one shows here'}
        </span>
        <span className={s.grow} />
        <Button size="small" variant="quiet" icon="refresh" onClick={rotate}>
          Rotate Secret…
        </Button>
      </div>
      {address?.why ? (
        <div className={s.controlRow}>
          <span className={s.hintLine}>{address.why}</span>
          {allow ? (
            <Button size="small" icon="external" onClick={() => void openExternal(allow)}>
              Open Tailscale
            </Button>
          ) : null}
        </div>
      ) : null}
      {address?.way ? <WebhookAddressRow id={item.id} way={address.way} onChanged={() => setTurn((n) => n + 1)} /> : null}
      <span className={s.hintLine}>
        {address?.refetches
          ? 'What GitHub can’t deliver while this computer is off is fetched when it is back, up to 3 days later.'
          : 'While this computer is off, the service’s own retries decide what still arrives. A whale on a factory answers all the time.'}
      </span>
    </>
  );
}

function Step({ children, wide }: { children: ReactNode; wide?: boolean }) {
  return <li data-wide={wide || undefined}>{children}</li>;
}
