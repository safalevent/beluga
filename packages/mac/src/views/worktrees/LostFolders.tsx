import { useEffect, useState } from 'react';
import type { LostFolder } from '@beluga/workspaces/lost-folders.js';
import { formatBytes } from '@beluga/shared/format.js';
import { Alert } from '../../components/Alert.js';
import { Button } from '../../components/ui.js';
import { toast, useApi, useBeluga } from '../../lib/beluga.js';
import { agoText } from '../project/home-model.js';
import s from './worktrees.module.css';

const SHOWN = 12;
const folders = (n: number): string => `${n} leftover folder${n === 1 ? '' : 's'}`;

/**
 * Under the list: folders of deleted worktrees and chats that nothing knows any more. Nothing when there
 * are none, or when this place can't say (an older Beluga; on a factory, only its admins are told).
 */
export function LostFolders() {
  const api = useApi();
  const { client } = useBeluga();
  const [lost, setLost] = useState<readonly LostFolder[]>([]);
  const [asking, setAsking] = useState(false);
  const look = (): Promise<void> => api.workspaces.lostFolders().then((all) => setLost(all as readonly LostFolder[]), () => setLost([]));
  useEffect(() => void look(), [api]);
  if (!lost.length) return null;
  const bytes = lost.reduce((n, f) => n + (f.bytes ?? 0), 0);
  const remove = async (): Promise<void> => {
    setAsking(false);
    try {
      const gone = (await api.workspaces.removeLostFolders(lost.map((f) => f.path))) as number;
      toast(client, gone === lost.length ? `Removed ${folders(gone)}.` : `Removed ${folders(gone)}. The rest are in use, or changed meanwhile.`, 'success');
    } catch (err) {
      toast(client, err instanceof Error ? err.message : String(err), 'error');
    }
    await look();
  };
  return (
    <div className={s.lost} data-lost-folders={lost.length}>
      <span>
        {folders(lost.length)}
        {bytes ? ` · ${formatBytes(bytes)}` : ''} that no project or chat uses
      </span>
      <Button size="small" variant="quiet" onClick={() => setAsking(true)}>
        Remove…
      </Button>
      {asking ? (
        <Alert
          icon="alert"
          tone="danger"
          title={`Remove ${folders(lost.length)}?`}
          message={
            <>
              <p>These were left by worktrees and chats that are gone. There is no git in them, so nothing can bring their files back.</p>
              <ul className={s.lostList}>
                {lost.slice(0, SHOWN).map((f) => (
                  <li key={f.path}>
                    <code>{f.path}</code> · {f.bytes === undefined ? 'size not known' : formatBytes(f.bytes)} · {agoText(f.at)}
                  </li>
                ))}
                {lost.length > SHOWN ? <li>and {lost.length - SHOWN} more</li> : null}
              </ul>
            </>
          }
          confirm={{ label: 'Remove', destructive: true, onClick: () => void remove() }}
          onCancel={() => setAsking(false)}
        />
      ) : null}
    </div>
  );
}
