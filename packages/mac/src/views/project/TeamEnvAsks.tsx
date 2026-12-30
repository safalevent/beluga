import { useState } from 'react';
import { type TeamEnvAsk, type TeamEnvChoice, type TeamEnvOffer, type TeamEnvShare, teamEnvDetail, teamEnvWords, teamOfferWords, teamShareDetail, teamShareWords, wantPlace, wantedKeys } from '@beluga/shared/team-env.js';
import { codeMatesOf } from '@beluga/core/team/model.js';
import { Icon } from '../../components/Icon.js';
import { ActionsDropdown } from '../../components/SpecMenu.js';
import { Button, IconButton, Tip } from '../../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { openSheet } from '../../lib/sheets.js';
import { sameDeep } from '../../lib/stable.js';
import s from './env-asks.module.css';
import { thisComputer } from '../../lib/os-words.js';

const NO_ASKS: readonly TeamEnvAsk[] = [];
const NO_SHARES: readonly TeamEnvShare[] = [];
const NO_OFFERS: readonly TeamEnvOffer[] = [];
/** Key names shown on the row; the rest are in the tip. */
const SHOWN = 3;

/** Whether a project's Environment has a team line to show (an ask, one of yours waiting, or Always on). */
export function useTeamEnvLines(projectId: string): boolean {
  return useApp((st) => (st.team.envAsks ?? NO_ASKS).some((a) => a.projectId === projectId) || (st.team.envOffers ?? NO_OFFERS).some((o) => o.projectId === projectId) || (st.team.envShares ?? NO_SHARES).some((x) => x.projectId === projectId) || Boolean(st.team.envAsked?.[projectId]) || (codeMatesOf(st.team, projectId).length > 0 && (st.team.envAlways ?? []).includes(projectId)));
}

/**
 * A teammate shared values newer than yours (BLG-1071), in the project's Environment and above each
 * of its worktrees' chats: the names (and which replace yours), then Use Them, or Not Now. Once you
 * said Use Them it waits for a teammate who has them to be online.
 */
function TeamShareRow({ share }: { share: TeamEnvShare }) {
  const api = useApi();
  const { client } = useBeluga();
  const [busy, setBusy] = useState(false);
  const run = (p: Promise<unknown>): void => {
    setBusy(true);
    void p.catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error')).finally(() => setBusy(false));
  };
  const replaces = share.keys.some((k) => k.yoursChanged) ? 'replaces a change of yours' : share.keys.some((k) => k.replaces) ? 'replaces yours' : 'new here';
  return (
    <div className={s.ask} role="status" aria-label={teamShareWords(share)} title={teamShareDetail(share.keys)}>
      <Icon name={share.accepted ? 'clock' : 'download'} size={13} className={s.icon} />
      <span className={s.text}>
        <strong>{share.name}</strong> shared
        {share.keys.slice(0, SHOWN).map((k) => (
          <code key={`${k.path}:${k.key}`} className={s.key}>
            {k.key}
          </code>
        ))}
        {share.keys.length > SHOWN ? (
          <Tip label={teamShareDetail(share.keys)}>
            <span className={s.moreKeys}>+{share.keys.length - SHOWN} more</span>
          </Tip>
        ) : null}
        <span className={s.detail}>{share.accepted ? ' · it comes when someone who has it is online' : ` · ${replaces}`}</span>
      </span>
      {share.accepted ? null : (
        <>
          <Button size="small" variant="quiet" disabled={busy} onClick={() => run(api.team.envSkip(share.id))}>
            Not Now
          </Button>
          <Tip label="It comes over your encrypted link from whoever on the team has it. Nothing else changes.">
            <Button size="small" disabled={busy} onClick={() => run(api.team.envUse(share.id))}>
              Use Them
            </Button>
          </Tip>
        </>
      )}
    </div>
  );
}

/** A project's shares from teammates (its page, and the strip above a worktree's chat). */
export function TeamEnvShares({ projectId }: { projectId: string }) {
  const shares = useApp((st) => (st.team.envShares ?? NO_SHARES).filter((x) => x.projectId === projectId), sameDeep);
  if (!shares.length) return null;
  return (
    <>
      {shares.map((x) => (
        <TeamShareRow key={x.id} share={x} />
      ))}
    </>
  );
}

/** The first few names, and a "+N more" whose tip has every one. */
function KeyNames({ wants }: { wants: TeamEnvAsk['wants'] }) {
  const keys = [...new Set(wants.flatMap((w) => w.keys))];
  return (
    <>
      {keys.slice(0, SHOWN).map((k) => (
        <code key={k} className={s.key}>
          {k}
        </code>
      ))}
      {keys.length > SHOWN ? (
        <Tip label={teamEnvDetail(wants)}>
          <span className={s.moreKeys}>+{keys.length - SHOWN} more</span>
        </Tip>
      ) : null}
    </>
  );
}

/**
 * A teammate has .env keys this Mac lacks (BLG-1363): their names, then Review (every name, to
 * tick, then Ask), or Not Now. Nothing is asked before you say so.
 */
function TeamOfferRow({ offer }: { offer: TeamEnvOffer }) {
  const api = useApi();
  const { client } = useBeluga();
  const [busy, setBusy] = useState(false);
  const skip = (): void => {
    setBusy(true);
    void api.team
      .envOfferSkip(offer.id)
      .catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'))
      .finally(() => setBusy(false));
  };
  return (
    <div className={s.ask} role="status" aria-label={teamOfferWords(offer)} title={teamEnvDetail(offer.wants)}>
      <Icon name="download" size={13} className={s.icon} />
      <span className={s.text}>
        <strong>{offer.name}</strong> has
        <KeyNames wants={offer.wants} />
        <span className={s.detail}> · {thisComputer()} lacks {wantedKeys(offer.wants) === 1 ? 'it' : 'them'}</span>
      </span>
      <Button size="small" disabled={busy} onClick={() => openSheet({ kind: 'team_env_pick', mode: 'offer', id: offer.id })}>
        Review
      </Button>
      <Button size="small" variant="quiet" disabled={busy} onClick={skip}>
        Not Now
      </Button>
    </div>
  );
}

/**
 * A teammate's Mac lacks .env keys yours has (BLG-1071): their names, then Review (every name, to
 * tick, then Send: BLG-1363), Don't Send, or behind ••• all of them once, or Always for This Team.
 * Only the keys sent go, over the encrypted link.
 */
function TeamEnvRow({ ask }: { ask: TeamEnvAsk }) {
  const api = useApi();
  const { client } = useBeluga();
  const [busy, setBusy] = useState(false);
  const n = wantedKeys(ask.wants);
  const decide = (choice: TeamEnvChoice): void => {
    setBusy(true);
    void api.team
      .envDecide(ask.id, choice)
      .then(
        (r) => {
          if (choice === 'never') return;
          toast(client, r.waiting ? `They go to ${ask.name} when their computer is back` : `Sent ${r.sent === 1 ? '1 key' : `${r.sent} keys`} to ${ask.name}`, 'success');
        },
        (err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'),
      )
      .finally(() => setBusy(false));
  };
  return (
    <div className={s.ask} role="status" aria-label={teamEnvWords(ask)} title={teamEnvDetail(ask.wants)}>
      <Icon name="lock" size={13} className={s.icon} />
      <span className={s.text}>
        <strong>{ask.name}</strong> asks for
        <KeyNames wants={ask.wants} />
        <span className={s.detail}>
          from {ask.wants.length === 1 ? wantPlace(ask.wants[0]!) : 'your env files'} · their computer lacks {n === 1 ? 'it' : 'them'}
        </span>
      </span>
      <Tip label="See every key, and tick the ones that go">
        <Button size="small" disabled={busy} onClick={() => openSheet({ kind: 'team_env_pick', mode: 'ask', id: ask.id })}>
          Review
        </Button>
      </Tip>
      <Button size="small" variant="quiet" disabled={busy} onClick={() => decide('never')}>
        Don’t Send
      </Button>
      <ActionsDropdown
        items={[
          { label: n === 1 ? 'Send It Once' : `Send All ${n} Once`, hint: 'Only these keys go, over your encrypted link. Nothing they already have changes.', onSelect: () => decide('once') },
          { label: 'Always for This Team', hint: 'Teammates get keys they lack without asking; Ask Each Time takes it back', onSelect: () => decide('always') },
        ]}
      >
        <IconButton size="small" icon="more" label="More for sending env keys" disabled={busy} />
      </ActionsDropdown>
    </div>
  );
}

/** On a project's page: teammates' asks for its env, the ask of yours waiting, and Always for This Team. */
export function TeamEnvAsks({ projectId }: { projectId: string }) {
  const api = useApi();
  const { client } = useBeluga();
  const asks = useApp((st) => (st.team.envAsks ?? NO_ASKS).filter((a) => a.projectId === projectId), sameDeep);
  const offers = useApp((st) => (st.team.envOffers ?? NO_OFFERS).filter((o) => o.projectId === projectId), sameDeep);
  const asked = useApp((st) => st.team.envAsked?.[projectId], sameDeep);
  const always = useApp((st) => codeMatesOf(st.team, projectId).length > 0 && (st.team.envAlways ?? []).includes(projectId));
  const shared = useApp((st) => (st.team.envShares ?? NO_SHARES).some((x) => x.projectId === projectId));
  if (!asks.length && !offers.length && !asked && !always && !shared) return null;
  const forget = (): void => void api.team.envForget(projectId).catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'));
  return (
    <div className={s.list}>
      <TeamEnvShares projectId={projectId} />
      {offers.map((o) => (
        <TeamOfferRow key={o.id} offer={o} />
      ))}
      {asks.map((a) => (
        <TeamEnvRow key={a.id} ask={a} />
      ))}
      {asked ? (
        <div className={s.ask} role="status" aria-label={`Asked ${asked.name} for env keys`}>
          <Icon name="clock" size={13} className={s.icon} />
          <span className={s.text}>
            Asked <strong>{asked.name}</strong> for {asked.keys === 1 ? '1 key' : `${asked.keys} keys`} the team has and {thisComputer()} lacks
            <span className={s.detail}> · added here once they say yes</span>
          </span>
        </div>
      ) : null}
      {always ? (
        <div className={s.ask} role="status" aria-label="Env keys go to teammates without asking">
          <Icon name="people" size={13} className={s.icon} />
          <span className={s.text}>
            Teammates get keys they lack from yours without asking
          </span>
          <Button size="small" variant="quiet" onClick={forget}>
            Ask Each Time
          </Button>
        </div>
      ) : null}
    </div>
  );
}
