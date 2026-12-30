import { useEffect } from 'react';
import { TEAM_ENV_KEPT, type TeamEnvKeyRef, type TeamEnvKeyState, type TeamEnvKeyStatus, keyList, teamEnvCounts, teamKeyWords } from '@beluga/shared/team-env.js';
import { codeMatesOf } from '@beluga/core/team/model.js';
import { Icon, type IconName } from '../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../components/SpecMenu.js';
import { Button, IconButton, Tip, cx } from '../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../lib/beluga.js';
import { sameDeep } from '../lib/stable.js';
import e from './env-settings.module.css';

/**
 * A teamed project's variables as the team has them (BLG-1071): a bar over the list (how many are
 * the same everywhere, newer at a teammate, different, only yours, only theirs, with the one thing
 * to do next) and a mark on each row. Names and states only: no value ever leaves for a screen.
 */

const NONE: readonly TeamEnvKeyStatus[] = [];
/** The .env files the editor lists (merged, .env.local winning), and Beluga's own. */
const LISTED_FILES = ['.env.local', '.env'];

const MARK: Readonly<Record<TeamEnvKeyState, { icon: IconName; tone: string; label: string }>> = {
  same: { icon: 'check', tone: e.teamSame!, label: 'In step' },
  newer: { icon: 'download', tone: e.teamNewer!, label: 'Newer at a teammate' },
  differs: { icon: 'diff', tone: e.teamDiffers!, label: 'Differs' },
  'only-you': { icon: 'share', tone: e.teamOnly!, label: 'Only you' },
  theirs: { icon: 'download', tone: e.teamNewer!, label: 'Only theirs' },
};

export function useTeamSync(projectId: string | undefined): readonly TeamEnvKeyStatus[] | undefined {
  const teamed = useApp((st) => Boolean(projectId && codeMatesOf(st.team, projectId).length));
  const sync = useApp((st) => (projectId ? st.team.envSync?.[projectId] : undefined) ?? NONE, sameDeep);
  return teamed ? sync : undefined;
}

/** A row's status: Beluga's own variable, or the key in the main folder's .env (.env.local first). */
export function statusFor(sync: readonly TeamEnvKeyStatus[], key: string, own: boolean): TeamEnvKeyStatus | undefined {
  if (own) return sync.find((s) => s.path === TEAM_ENV_KEPT && s.key === key);
  for (const file of LISTED_FILES) {
    const s = sync.find((x) => x.path === file && x.key === key);
    if (s) return s;
  }
  return undefined;
}

function useTeamActions(projectId: string) {
  const api = useApi();
  const { client } = useBeluga();
  const say = (p: Promise<unknown>, done: (r: never) => string): void =>
    void p.then(
      (r) => toast(client, done(r as never), 'success'),
      (err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'error'),
    );
  return {
    share: (refs: readonly TeamEnvKeyRef[]) => say(api.team.envShare(projectId, [...refs]), (r: { shared: number }) => `Shared ${r.shared === 1 ? '1 value' : `${r.shared} values`} with your team`),
    fetch: (refs: readonly TeamEnvKeyRef[], from?: string) => say(api.team.envFetch(projectId, [...refs]), () => `Asked ${from ?? 'your team'}: it’s here once they say yes`),
  };
}

const refOf = (s: TeamEnvKeyStatus): TeamEnvKeyRef => ({ path: s.path, key: s.key });

/** The mark on one row: its state at a glance, and what can be done about it. */
export function TeamMark({ projectId, status }: { projectId: string; status: TeamEnvKeyStatus | undefined }) {
  const act = useTeamActions(projectId);
  if (!status) return null;
  const mark = MARK[status.state];
  const words = teamKeyWords(status);
  const items: ActionItem[] = [];
  if (status.from && (status.state === 'newer' || status.state === 'differs')) items.push({ label: `Use ${status.from.name}’s`, hint: 'Yours is replaced in the main folder', onSelect: () => act.fetch([refOf(status)], status.from!.name) });
  if (status.state === 'differs' || status.state === 'only-you' || (status.state === 'newer' && status.changedHere)) items.push({ label: 'Share Yours with the Team', hint: 'Teammates are asked to use it', onSelect: () => act.share([refOf(status)]) });
  const icon = <Icon name={mark.icon} size={10} />;
  if (!items.length)
    return (
      <Tip label={`${words}${status.sharedBy ? ` Shared by ${status.sharedBy}.` : ''}`}>
        <span className={cx(e.teamMarkAt, e.teamMark, mark.tone)} role="img" aria-label={`${status.key}: ${mark.label}`}>
          {icon}
        </span>
      </Tip>
    );
  return (
    <Tip label={words}>
      <span className={e.teamMarkAt}>
        <ActionsDropdown items={items}>
          <button type="button" className={cx(e.teamMark, mark.tone)} aria-label={`${status.key}: ${mark.label}`}>
            {icon}
          </button>
        </ActionsDropdown>
      </span>
    </Tip>
  );
}

/** Over a teamed project's list: how its keys stand with the team, and the one thing to do next. */
export function TeamEnvBar({ projectId, sync }: { projectId: string; sync: readonly TeamEnvKeyStatus[] }) {
  const api = useApi();
  const act = useTeamActions(projectId);
  const mates = useApp((st) => codeMatesOf(st.team, projectId).filter((m) => !m.indirect).map((m) => m.name), sameDeep);
  // Opening it looks at the files again (an edit made outside Beluga since).
  useEffect(() => {
    void api.team.envRefresh(projectId).catch(() => undefined);
  }, [projectId]);
  const n = teamEnvCounts(sync);
  const of = (state: TeamEnvKeyState): TeamEnvKeyStatus[] => sync.filter((s) => s.state === state);
  const theirs = of('theirs');
  const newer = of('newer');
  const onlyYou = of('only-you');
  const changed = sync.filter((s) => s.state === 'differs' && s.changedHere);
  const parts = [
    n.same ? `${n.same} the same` : '',
    n.newer ? `${n.newer} newer at ${keyList([...new Set(newer.map((s) => s.from?.name ?? 'a teammate'))])}` : '',
    n.differs ? `${n.differs} differ${n.differs === 1 ? 's' : ''}` : '',
    n['only-you'] ? `${n['only-you']} only yours` : '',
    n.theirs ? `${n.theirs} only theirs` : '',
  ].filter(Boolean);
  // One main action: what you lack first, then what's newer, then what only you have.
  const main = theirs.length
    ? { label: `Fetch ${theirs.length}`, tip: `${keyList(theirs.map((s) => s.key))}: asked of whoever has them`, run: () => act.fetch(theirs.map(refOf)) }
    : newer.length
      ? { label: `Use Newer (${newer.length})`, tip: `${keyList(newer.map((s) => s.key))}: yours are replaced`, run: () => act.fetch(newer.map(refOf)) }
      : onlyYou.length
        ? { label: `Share ${onlyYou.length} With the Team`, tip: `${keyList(onlyYou.map((s) => s.key))}: teammates are asked to use them`, run: () => act.share(onlyYou.map(refOf)) }
        : undefined;
  const more: ActionItem[] = [
    ...(changed.length ? [{ label: `Share Your ${changed.length === 1 ? 'Change' : `${changed.length} Changes`}`, hint: keyList(changed.map((s) => s.key)), onSelect: () => act.share(changed.map(refOf)) }] : []),
    ...(onlyYou.length && main?.label.startsWith('Share') !== true ? [{ label: `Share ${onlyYou.length} Only You Have`, hint: keyList(onlyYou.map((s) => s.key)), onSelect: () => act.share(onlyYou.map(refOf)) }] : []),
  ];
  const allSame = sync.length > 0 && n.same === sync.length;
  return (
    <div className={e.sourceBar} role="group" aria-label="Your team’s env">
      <Icon name="people" size={12} className={cx(e.sourceIcon, allSame && e.teamSame)} />
      <span className={e.sourceText}>
        {allSame ? `In step with ${keyList(mates)}` : `With ${keyList(mates)}`}
        <span className={e.muted}> · {sync.length ? (allSame ? `all ${sync.length} the same` : parts.join(' · ')) : 'nothing heard from them yet'}</span>
      </span>
      {main ? (
        <Tip label={main.tip}>
          <Button size="small" variant="quiet" onClick={main.run}>
            {main.label}
          </Button>
        </Tip>
      ) : null}
      {more.length ? (
        <ActionsDropdown items={more}>
          <IconButton size="small" icon="more" label="More for your team’s env" />
        </ActionsDropdown>
      ) : null}
    </div>
  );
}
