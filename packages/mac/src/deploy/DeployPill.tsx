import * as Popover from '@radix-ui/react-popover';
import { useState } from 'react';
import type { Deploy, DeployPhase } from '@beluga/core/ci/deploy.js';
import { deployLive, deployWords, timeLeft } from '@beluga/core/ci/deploy.js';
import { durationWords } from '@beluga/core/ci/model.js';
import type { PullRequest } from '@beluga/core/work-store.js';
import { Icon } from '../components/Icon.js';
import { Tip, cx } from '../components/ui.js';
import { useNow } from '../ci/use-ci.js';
import { DeployPanel } from './DeployPanel.js';
import b from '../layout/BranchControl.module.css';
import d from './deploy.module.css';

export type DeployFold = 'none' | 'pill' | 'all';

/** The pill's colour: blue while it goes, green deployed, red failed, amber waiting for someone. */
export const PHASE_TONE: Readonly<Record<DeployPhase, 'info' | 'ok' | 'error' | 'wait' | 'muted'>> = { running: 'info', waiting: 'wait', deployed: 'ok', failed: 'error', cancelled: 'muted' };

/** How long it has taken (or took): from its first run to its last stage's end. */
export const deployTook = (deploy: Deploy, now: number): number => (deploy.finishedAt ?? now) - deploy.startedAt;

/**
 * How far along, at a glance: a ring that fills job by job (easing as each one ends), then a check
 * or a mark once it's over. Calm: no glow, and it holds still with reduced motion.
 */
export function DeployMark({ deploy, size = 12 }: { deploy: Pick<Deploy, 'phase' | 'done' | 'total'>; size?: number }) {
  const { phase } = deploy;
  if (phase === 'deployed' || phase === 'failed' || phase === 'cancelled') {
    return (
      <span key={phase} className={cx(d.markDone, d[`mark_${phase}`])} style={{ width: size, height: size }} aria-hidden>
        <Icon name={phase === 'deployed' ? 'check' : phase === 'failed' ? 'x' : 'minus'} size={Math.round(size * 0.7)} />
      </span>
    );
  }
  const r = (size - 2) / 2;
  const around = 2 * Math.PI * r;
  const share = deploy.total ? Math.min(1, deploy.done / deploy.total) : 0;
  // A sliver even at the start, so it reads as a ring that has begun.
  const filled = Math.max(0.06, share);
  return (
    <svg className={d.ring} width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden>
      <circle className={d.ringTrack} cx={size / 2} cy={size / 2} r={r} />
      <circle className={d.ringFill} cx={size / 2} cy={size / 2} r={r} strokeDasharray={around} strokeDashoffset={around * (1 - filled)} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      {phase === 'running' ? <circle className={d.ringDot} cx={size / 2} cy={size / 2} r={Math.max(1, size / 7)} /> : null}
    </svg>
  );
}

interface PillProps {
  readonly wsId: string;
  readonly deploy: Deploy;
  readonly pr: PullRequest;
  readonly projectId: string;
  readonly into: string;
  readonly fold?: DeployFold;
  /** Ask for the deploy again (after a check is counted, or not). */
  readonly refresh?: () => void;
}

/** The pill's width in the toolbar (Toolbar.tsx fits the bar with it), roughly. */
export function deployPillWidth(deploy: Deploy, fold: DeployFold): number {
  const count = (deployLive(deploy) && deploy.total > 1 ? 30 : 0) + (deployLive(deploy) && deploy.expectedAt ? 28 : 0);
  if (fold !== 'none') return 34 + count + 24;
  const words = deployWords(deploy).length + (deploy.headline && deploy.phase !== 'deployed' ? deploy.headline.length + 3 : 6);
  return Math.min(words, 44) * 5.8 + 40 + count + 24;
}

/**
 * Where the merge's deploy is, in place of "Merged" beside the worktree's name: one line however
 * big the pipeline (the job that matters most now, done/total jobs and a ring that fills), then
 * Deployed or Deploy failed. A new stage's name eases in. Clicking it opens the pipeline.
 */
export function DeployPill({ wsId, deploy, pr, projectId, into, fold = 'none', refresh = () => undefined }: PillProps) {
  const [open, setOpen] = useState(false);
  const live = deployLive(deploy);
  // Ticks while it goes, for the time left (only its words change, now and then).
  const now = useNow(live && deploy.expectedAt !== undefined);
  const left = timeLeft(deploy, now);
  const words = deployWords(deploy);
  const tone = PHASE_TONE[deploy.phase];
  // Over: how long it took; going or failed: which job.
  const detail = deploy.phase === 'deployed' || deploy.phase === 'cancelled' ? durationWords(deployTook(deploy, now)) : deploy.headline;
  const count = live && deploy.total > 1 ? `${deploy.done}/${deploy.total}` : undefined;
  const usual = deploy.typicalMs ? `usually ${durationWords(deploy.typicalMs)}, from the last ${deploy.basedOn} that passed` : '';
  const timing = left ? (left.over ? ` · taking longer than usual (${usual})` : ` · about ${left.words.replace(/^~/, '')} left (${usual})`) : '';
  const tip = `${words}${deploy.headline && deploy.phase !== 'deployed' ? `: ${deploy.headline}` : ''}${count ? ` · ${count} jobs done` : ''}${timing} · PR #${pr.number} · show the pipeline`;
  return (
    <Popover.Root open={open} onOpenChange={setOpen}>
      <Tip label={tip}>
        <Popover.Trigger asChild>
          <button type="button" className={b.pillButton} data-deploy-phase={deploy.phase} aria-label={`${words}. Show the pipeline`}>
            <span className={cx(b.pill, b[`pill_${tone}`], d.pill)}>
              <DeployMark deploy={deploy} size={12} />
              {fold === 'none' ? (
                <span key={words} className={d.swap}>
                  {words}
                </span>
              ) : null}
              {fold === 'none' && detail ? (
                <span key={detail} className={cx(d.swap, d.detail)}>
                  {detail}
                </span>
              ) : null}
              {count ? <span className={d.count}>{count}</span> : null}
              {left && !left.over ? (
                <span key={left.words} className={cx(d.count, d.swap)}>
                  {left.words}
                </span>
              ) : null}
              <span className={b.pillPr}>#{pr.number}</span>
            </span>
          </button>
        </Popover.Trigger>
      </Tip>
      <Popover.Portal>
        <Popover.Content className={d.popover} side="bottom" align="start" sideOffset={8} collisionPadding={12} aria-label="The deploy after the merge">
          <DeployPanel wsId={wsId} deploy={deploy} pr={pr} projectId={projectId} into={into} close={() => setOpen(false)} refresh={refresh} />
        </Popover.Content>
      </Popover.Portal>
    </Popover.Root>
  );
}
