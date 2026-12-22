import { useEffect, useState } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import type { ServerBuild, UpdateStatus, UpdateStep } from '@beluga/shared/factory-update.js';
import { CommandLine } from '../../components/FormSheet.js';
import { Button } from '../../components/ui.js';
import { Sheet } from '../../dialogs/native/parts.js';
import { useBeluga } from '../../lib/beluga.js';
import { thisComputer } from '../../lib/os-words.js';
import p from './page.module.css';

/**
 * Update Beluga on <factory>… (BLG-1651), for admins, behind the factory page's •••: the latest stable
 * release, or a Linux server file `npm run build:pre` made on this Mac, sent over the factory link.
 * The factory installs it for its own user and restarts; the sheet follows each step. When the install
 * needs the administrator, it shows the command to run there instead.
 */

const POLL_MS = 1_500;
const words = (err: unknown): string => (err instanceof Error ? err.message : String(err)).replace(/^Error:\s*/, '');
const ago = (at: number): string => {
  const min = Math.round((Date.now() - at) / 60_000);
  return min < 1 ? 'just now' : min < 60 ? `${min} min ago` : min < 60 * 24 ? `${Math.round(min / 60)} h ago` : `${Math.round(min / 1440)} days ago`;
};
const mb = (bytes: number): string => `${Math.round(bytes / 1024 / 1024)} MB`;

/** Which source: the latest release, or a build file's path. */
type Source = 'stable' | string;

export function UpdateSheet({ factory, close }: { readonly factory: FactoryView; readonly close: () => void }) {
  const { home: client } = useBeluga();
  const [builds, setBuilds] = useState<readonly ServerBuild[]>();
  const [source, setSource] = useState<Source>('stable');
  /** The latest release there is, and whether it is newer (undefined: still asked, or an older Beluga there can't say). */
  const [release, setRelease] = useState<UpdateStatus>();
  const [status, setStatus] = useState<UpdateStatus>();
  const [said, setSaid] = useState<string>();
  const [started, setStarted] = useState(false);

  useEffect(() => {
    void client.call('factory.update', factory.id, { kind: 'builds' }).then(
      (list) => setBuilds(list as ServerBuild[]),
      () => setBuilds([]),
    );
    void client.call('factory.update', factory.id, { kind: 'check' }).then(
      (s) => setRelease(s as UpdateStatus),
      () => undefined,
    );
  }, [client, factory.id]);

  const going = started && status && (status.state === 'sending' || status.state === 'installing' || status.state === 'restarting');

  // While it goes: how it stands, every moment (the link drops while Beluga there restarts).
  useEffect(() => {
    if (!going) return undefined;
    const timer = setInterval(() => {
      void client.call('factory.update', factory.id, { kind: 'status' }).then(
        (s) => setStatus(s as UpdateStatus),
        () => setStatus((was) => (was?.state === 'restarting' || was?.state === 'installing' ? { ...was, words: `Restarting Beluga on ${factory.name}…` } : was)),
      );
    }, POLL_MS);
    return () => clearInterval(timer);
  }, [going, client, factory.id, factory.name]);

  const update = (): void => {
    setSaid(undefined);
    const step: UpdateStep = source === 'stable' ? { kind: 'stable' } : { kind: 'file', path: source };
    void client.call('factory.update', factory.id, step).then(
      (s) => {
        setStatus(s as UpdateStatus);
        setStarted(true);
      },
      (err: unknown) => setSaid(words(err)),
    );
  };

  return (
    <Sheet
      title={`Update Beluga on ${factory.name}`}
      subtitle={`It runs Beluga ${factory.version} now. It updates only when nothing runs there, then starts again by itself.`}
      icon="download"
      close={close}
      footer={
        <>
          <span />
          {started && !going ? (
            <Button variant="primary" onClick={close}>
              Done
            </Button>
          ) : (
            <Button variant="primary" disabled={Boolean(going) || !builds || (source === 'stable' && release?.newer === false)} onClick={update}>
              {going ? 'Updating…' : 'Update'}
            </Button>
          )}
        </>
      }
    >
      <div className={p.stack} data-factory-update>
        {!started ? (
          <div className={p.presets} role="radiogroup" aria-label="Update to">
            <label className={p.preset}>
              <input type="radio" name="source" checked={source === 'stable'} onChange={() => setSource('stable')} />
              <span className={p.rowText}>
                <span>The latest release</span>
                <span className={p.dim}>{release?.words ?? 'Beluga’s newest stable version, from GitHub.'}</span>
              </span>
            </label>
            {(builds ?? []).map((b) => (
              <label key={b.path} className={p.preset}>
                <input type="radio" name="source" checked={source === b.path} onChange={() => setSource(b.path)} />
                <span className={p.rowText}>
                  <span>
                    {b.channel === 'pre' ? 'Beluga Pre' : 'Beluga'} built on {thisComputer()}, {ago(b.at)}
                  </span>
                  <span className={p.dim}>
                    {b.name} · {b.arch} · {mb(b.size)}
                  </span>
                </span>
              </label>
            ))}
            {builds && !builds.length ? <span className={p.dim}>To send a build from {thisComputer()}, run `npm run build:pre` in packages/mac first.</span> : null}
          </div>
        ) : null}
        {status && started ? (
          <div className={p.stack} data-update-state={status.state} role="status">
            <span>{status.words}</span>
            {status.state === 'sending' && status.progress !== undefined ? <progress max={1} value={status.progress} aria-label="Sent" /> : null}
            {status.command ? <CommandLine command={status.command} /> : null}
          </div>
        ) : null}
        {said ? (
          <span className={p.dim} role="alert">
            {said}
          </span>
        ) : null}
      </div>
    </Sheet>
  );
}
