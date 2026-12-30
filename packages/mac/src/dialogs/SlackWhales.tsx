import { type FormEvent, useState } from 'react';
import { whalesIn } from '@beluga/core/slack/model.js';
import { SLACK_APPS_PAGE } from '@beluga/core/slack/whales/model.js';
import { Button } from '../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { copyText } from '../lib/copy.js';
import { openSheet } from '../lib/sheets.js';
import { openExternal } from '../lib/system.js';
import { Group, More, Row } from './settings-controls.js';
import { TokenField } from './SlackSettings.js';
import s from './settings.module.css';
import k from './slack.module.css';

const errorText = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * Whales in Slack (docs/slack.md, Whales of their own): one key, once per workspace, and any whale can
 * have a Slack user of its own. Optional: with none, nothing else changes.
 */
export function SlackWhales() {
  const api = useApi();
  const { client } = useBeluga();
  const whales = useApp((st) => whalesIn(st.slack));
  const [open, setOpen] = useState(false);
  const [key, setKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const there = Object.values(whales.each).filter((w) => w.state === 'on').length;

  const save = async (ev: FormEvent): Promise<void> => {
    ev.preventDefault();
    setBusy(true);
    setError('');
    try {
      const r = await api.slack.setupWhales(key.trim());
      if (!r.ok) return setError(r.error);
      setKey('');
      setOpen(false);
      toast(client, 'Your whales can join Slack now', 'success');
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const copyManifest = (): void => {
    void api.slack
      .manifest()
      .then(({ manifest }) => copyText(manifest))
      .then(
        () => toast(client, 'Manifest copied', 'success'),
        (err: unknown) => toast(client, errorText(err), 'error'),
      );
  };
  const steps = (
    <>
      {whales.appReady ? null : (
        <Row label="1. Update the Beluga app in Slack" detail="Copy the manifest and paste it in the app’s App Manifest page. Save, then click Reinstall to Workspace under OAuth & Permissions.">
          <Button size="small" variant="quiet" icon="copy" onClick={copyManifest}>
            Copy Manifest
          </Button>
          <Button size="small" icon="external" onClick={() => void openExternal(SLACK_APPS_PAGE)}>
            Open Slack Apps
          </Button>
        </Row>
      )}
      <Row label={whales.appReady ? 'Paste the app’s user token' : '2. Paste its user token'} detail="User OAuth Token, on the app’s OAuth & Permissions page. It stays on your computers. Teammates never get it.">
        {whales.appReady ? (
          <Button size="small" icon="external" onClick={() => void openExternal(SLACK_APPS_PAGE)}>
            Open Slack Apps
          </Button>
        ) : null}
      </Row>
      <form className={s.endpointForm} onSubmit={(ev) => void save(ev)}>
        <TokenField label="User token" hint="User OAuth Token, starts with xoxp-" value={key} onChange={setKey} />
        {error ? <div className={k.error} role="alert">{error}</div> : null}
        <div className={s.endpointBar}>
          <Button size="small" variant="primary" type="submit" disabled={busy || !key.trim()}>
            {busy ? 'Checking…' : 'Save'}
          </Button>
        </div>
      </form>
    </>
  );
  return (
    <Group title="Whales in Slack">
      {whales.ready ? (
        <>
          <Row label="Whales can join Slack" detail={whales.problem ?? (there ? `${there === 1 ? 'One whale is' : `${there} whales are`} there now.` : 'Turn it on in a whale’s About, or add several at once.')}>
            <Button size="small" onClick={() => openSheet({ kind: 'whales_to_slack' })}>
              Add Whales…
            </Button>
          </Row>
          {whales.problem ? steps : null}
          <More label="The key">
            <Row label="Forget the key" detail={`Added by ${whales.by ?? 'you'}. Without it no whale can join, and one that is there can’t be renamed or taken out.`}>
              <Button size="small" variant="quiet" tone="error" onClick={() => void api.slack.forgetWhalesKey().catch((err: unknown) => toast(client, errorText(err), 'error'))}>
                Forget
              </Button>
            </Row>
          </More>
        </>
      ) : (
        <>
          <Row label="Let whales be Slack users" detail={`Optional. Each whale you pick gets its own name and face in Slack. You set this up once.${whales.by ? ` On your team, ${whales.by} has the key.` : ''}`}>
            {open ? null : (
              <Button size="small" onClick={() => setOpen(true)}>
                Set Up
              </Button>
            )}
          </Row>
          {open ? steps : null}
        </>
      )}
    </Group>
  );
}
