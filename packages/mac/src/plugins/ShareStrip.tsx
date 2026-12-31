import { useState } from 'react';
import type { PluginView } from '@beluga/plugins/model.js';
import { Icon } from '../components/Icon.js';
import { Button } from '../components/ui.js';
import { toast, useBeluga } from '../lib/beluga.js';
import { namesOf, shareWords } from './share-words.js';
import { usePlugins } from './use-plugins.js';
import s from './plugins.module.css';

/**
 * Over a page of a plugin that can work with a team, on a project that has one: share what it keeps
 * there? Asked once, by Beluga and never by the page. Settings › Plugins changes it later.
 */
export function ShareStrip({ plugin, projectId }: { readonly plugin: PluginView; readonly projectId: string }) {
  const { home } = useBeluga();
  const [busy, setBusy] = useState(false);
  const share = usePlugins().team?.shares.find((x) => x.plugin === plugin.id && x.project === projectId);
  if (share?.state !== 'ask') return null;
  const answer = (yes: boolean): void => {
    setBusy(true);
    void home.api.plugins
      .share(plugin.id, projectId, yes)
      .catch((err: unknown) => toast(home, err instanceof Error ? err.message : String(err), 'error'))
      .finally(() => setBusy(false));
  };
  const many = share.people.length > 1;
  return (
    <div className={s.shareStrip} role="region" aria-label={`Share ${plugin.name} with the team`}>
      <Icon name="people" size={16} />
      <span className={s.shareText} title={shareWords(plugin.name, share.people)}>
        <span className={s.shareTitle}>
          Work in {plugin.name} with <span translate="no">{namesOf(share.people)}</span>?
        </span>
        <span className={s.shareDetail}>
          What it keeps for this project stays the same for {many ? 'all of you' : 'both of you'}. Nothing is shared until you say yes.
        </span>
      </span>
      <Button size="small" variant="quiet" disabled={busy} onClick={() => answer(false)}>
        Not Now
      </Button>
      <Button size="small" variant="primary" disabled={busy} onClick={() => answer(true)}>
        Share
      </Button>
    </div>
  );
}
