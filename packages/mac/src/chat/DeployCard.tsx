import { memo } from 'react';
import type { DeployedMark, LogItem } from '@beluga/core/store.js';
import { Icon, type IconName } from '../components/Icon.js';
import { Button, cx } from '../components/ui.js';
import { useApp } from '../lib/beluga.js';
import { openExternal } from '../lib/system.js';
import { askBeforeWork } from '../lib/work-confirm.js';
import s from './deploy-card.module.css';

export type DeployedItem = Extract<LogItem, { type: 'system' }> & {
  readonly deployed: DeployedMark;
};

export const isDeployedItem = (l: LogItem): l is DeployedItem => l.type === 'system' && Boolean((l as { deployed?: DeployedMark }).deployed);

const TONE: Readonly<Record<DeployedMark['phase'], { readonly tone: 'ok' | 'error' | 'warn'; readonly icon: IconName }>> = {
  deployed: { tone: 'ok', icon: 'check' },
  failed: { tone: 'error', icon: 'alert' },
  cancelled: { tone: 'warn', icon: 'stop' },
  missing: { tone: 'warn', icon: 'clock' },
};

function titleOf(m: DeployedMark): string {
  const what = m.deploys ? 'Deploy' : `Checks on ${m.into}`;
  if (m.phase === 'deployed') return m.deploys ? 'Deployed' : `${what} passed`;
  if (m.phase === 'failed') return `${what} failed`;
  if (m.phase === 'cancelled') return `${what} cancelled`;
  return 'Nothing ran';
}

/** The sentence under the title: what happened to the worktree. */
function wordsOf(m: DeployedMark): string {
  const then = m.then === 'delete' ? 'deleted' : 'archived';
  if (m.phase === 'deployed') return m.then ? `This worktree is ${then}${m.kept ? ` instead of deleted: ${m.kept}` : ''}.` : 'Everything after the merge passed.';
  const kept = m.then ? `This worktree stays here, so it isn’t ${then}.` : '';
  if (m.phase === 'missing') return `Nothing ran on ${m.into} after the merge, so there was no deploy to wait for. ${kept}`.trim();
  if (m.phase === 'cancelled') return `It stopped before it finished. ${kept}`.trim();
  return kept || 'Your agent can read the failed logs and fix it on a new pull request.';
}

/**
 * How the deploy after this worktree's merge ended (core/ci/after-deploy.ts), in its chat: a solid
 * card with a tinted header. A failed one names what failed, with Fix Deploy and View on GitHub; a
 * passed one is a quiet line, as the worktree is going away anyway.
 */
export const DeployCard = memo(function DeployCard({ item }: { item: DeployedItem }) {
  const m = item.deployed;
  const wsId = item.channel.startsWith('ws:') ? item.channel.slice(3) : undefined;
  // Fix Deploy only while the worktree is here to work in.
  const here = useApp((st) => Boolean(wsId && st.projects.some((p) => p.workspaces.some((w) => w.id === wsId && !w.archived))));
  const { tone, icon } = TONE[m.phase];
  const pr = m.number ? `PR #${m.number}` : 'the merge';
  return (
    <div className={s.wrap}>
      <div className={cx(s.card, s[`tone_${tone}`])} data-deployed={m.phase} role="status" aria-label={item.text}>
        <div className={s.head}>
          <Icon name={icon} size={12} />
          <span className={s.title}>{titleOf(m)}</span>
          <span className={s.after}>
            after{' '}
            {m.url ? (
              <button type="button" className={s.prLink} onClick={() => void openExternal(m.url!)} title={`Open ${pr} on GitHub`}>
                {pr}
              </button>
            ) : (
              pr
            )}
          </span>
        </div>
        <div className={s.body}>
          {m.failed?.length ? (
            <ul className={s.failed}>
              {m.failed.map((name) => (
                <li key={name}>
                  <Icon name="x" size={10} />
                  <span>{name}</span>
                </li>
              ))}
            </ul>
          ) : null}
          <p className={s.words}>{wordsOf(m)}</p>
          {(m.phase === 'failed' && here && wsId) || m.link ? (
            <div className={s.actions}>
              {m.phase === 'failed' && here && wsId ? (
                <Button size="small" variant="danger" icon="claude" onClick={() => askBeforeWork(wsId, 'investigate_deploy')}>
                  Fix Deploy…
                </Button>
              ) : null}
              {m.link ? (
                <Button size="small" variant="quiet" icon="external" onClick={() => void openExternal(m.link!)}>
                  {m.phase === 'deployed' ? 'Open the Site' : 'View on GitHub'}
                </Button>
              ) : null}
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
});
