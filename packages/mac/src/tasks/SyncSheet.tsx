import { useState } from 'react';
import { PROVIDER_INFO, type ProjectSync, type SyncProvider } from '@beluga/core/board/model.js';
import { teammatesOf } from '@beluga/core/team/model.js';
import { JIRA_KEY_URL, LINEAR_KEY_URL, YOUTRACK_KEY_URL, jiraKey, jiraProblem, linearKeyProblem, youTrackKey, youTrackProblem } from '@beluga/shared/tracker-keys.js';
import { Alert, Checkbox } from '../components/Alert.js';
import { Field, FormSheet, Popup, TextInput, formStyles as f } from '../components/FormSheet.js';
import { Icon } from '../components/Icon.js';
import { Button, Segmented, cx } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { openExternal } from '../lib/system.js';
import { ago } from './tasks-model.js';
import { useBoard } from './use-tasks.js';
import s from './SyncSheet.module.css';
import { TrackerLogo } from './TrackerLogo.js';
import { TrackerPeople } from './TrackerPeople.js';
import { thisComputer } from '../lib/os-words.js';

interface Team {
  readonly id: string;
  readonly key: string;
  readonly name: string;
}

/** What each tracker calls the group a board syncs with, and where its key comes from. */
const WORDS: Readonly<Record<SyncProvider, { readonly group: string; readonly groups: string; readonly change: string; readonly secret: 'key' | 'token'; readonly keyUrl: string; readonly make: string; readonly kept: string }>> = {
  linear: { group: 'Team', groups: 'teams', change: 'Change Team or Key…', secret: 'key', keyUrl: LINEAR_KEY_URL, make: 'Create one in Linear', kept: 'title, status, priority, labels, estimate, due date, parent, and the brief as the description' },
  jira: { group: 'Project', groups: 'projects', change: 'Change Project or Token…', secret: 'token', keyUrl: JIRA_KEY_URL, make: 'Create one at Atlassian', kept: 'summary, status (through the workflow), priority, labels, due date, parent, and the brief as the description' },
  youtrack: { group: 'Project', groups: 'projects', change: 'Change Project or Token…', secret: 'token', keyUrl: YOUTRACK_KEY_URL, make: 'See how to create one', kept: 'summary, parent, shared tags, and the brief as the description; and state, priority, due date and story points where the project has them' },
};

/**
 * Sync a project's tasks with Linear, Jira or YouTrack, both ways: Linear takes a personal API key,
 * Jira a site, your email and an API token, YouTrack an address and a permanent token; then pick the
 * team (Linear) or project (Jira, YouTrack), and choose
 * Autosync (every minute, and moments after a change here). Once connected: what it syncs with,
 * when it last synced, Sync Now, Autosync, and Disconnect. The key stays on this Mac.
 */
export function SyncSheet({ projectId, people, close }: { projectId: string; people?: true | undefined; close: () => void }) {
  const sync = useBoard().sync?.[projectId];
  const project = useApp((st) => st.projects.find((p) => p.id === projectId));
  const [changing, setChanging] = useState(false);
  const [inviting, setInviting] = useState(Boolean(people));
  if (!project) return <FormSheet title="Sync with a Tracker" intro="That project is gone." submitLabel="OK" hideSubmit onSubmit={close} onCancel={close} />;
  if (sync && inviting) return <TrackerPeople projectId={projectId} sync={sync} onBack={() => setInviting(false)} />;
  if (sync && !changing) return <Connected projectId={projectId} name={project.name} sync={sync} onChange={() => setChanging(true)} onInvite={() => setInviting(true)} close={close} />;
  return <ConnectForm projectId={projectId} name={project.name} close={close} was={sync?.provider} onBack={sync ? () => setChanging(false) : undefined} />;
}

interface JiraTyped {
  readonly site: string;
  readonly email: string;
  readonly token: string;
}

interface YouTrackTyped {
  readonly site: string;
  readonly token: string;
}

function ConnectForm({ projectId, name, close, onBack, was }: { projectId: string; name: string; close: () => void; onBack: (() => void) | undefined; was: SyncProvider | undefined }) {
  const api = useApi();
  const [kind, setKind] = useState<SyncProvider>(was ?? 'linear');
  const [linear, setLinear] = useState('');
  const [jira, setJira] = useState<JiraTyped>({ site: '', email: '', token: '' });
  const [youtrack, setYoutrack] = useState<YouTrackTyped>({ site: '', token: '' });
  const [touched, setTouched] = useState(false);
  const [found, setFound] = useState<{ workspace?: string; teams: readonly Team[] }>();
  const [team, setTeam] = useState('');
  const [auto, setAuto] = useState(true);
  const [pushExisting, setPushExisting] = useState(false);
  const label = PROVIDER_INFO[kind].label;
  const words = WORDS[kind];
  /** What's typed for each tracker: whole or not, what's wrong with it, and sync's one key. */
  const forms: Readonly<Record<SyncProvider, { readonly typed: boolean; readonly problem: () => string | undefined; readonly key: () => string }>> = {
    linear: { typed: Boolean(linear.trim()), problem: () => (linear.trim() ? linearKeyProblem(linear.trim()) : undefined), key: () => linear.trim() },
    jira: { typed: Boolean(jira.site.trim() && jira.email.trim() && jira.token.trim()), problem: () => jiraProblem(jira), key: () => jiraKey(jira) },
    youtrack: { typed: Boolean(youtrack.site.trim() && youtrack.token.trim()), problem: () => youTrackProblem(youtrack), key: () => youTrackKey(youtrack) },
  };
  const { typed } = forms[kind];
  const problem = typed || touched ? forms[kind].problem() : undefined;
  const key = forms[kind].key();
  const edited = (): void => setFound(undefined);
  return (
    <FormSheet
      title={onBack ? `Change how ${name} syncs` : `Sync ${name} with ${label}`}
      mark={<TrackerLogo provider={kind} size={20} />}
      intro={<p>Issues in a {label} {words.group.toLowerCase()} show up here as tasks, and tasks made here show up in {label}. A change on either side follows to the other. The {words.secret} stays on {thisComputer()}.</p>}
      submitLabel={found ? 'Connect' : words.secret === 'token' ? 'Check Token' : 'Check Key'}
      canSubmit={typed && !problem && (!found || Boolean(team))}
      cancelLabel={onBack ? 'Back' : 'Cancel'}
      onCancel={onBack ?? close}
      width={560}
      onSubmit={async () => {
        if (!found) {
          const r = await api.board.syncTeams(kind, key);
          if (!r.ok) return r.error;
          if (!r.teams.length) return `This ${words.secret === 'token' ? 'account' : 'key'} sees no ${words.groups} in ${label}`;
          setFound({ ...(r.workspace ? { workspace: r.workspace } : {}), teams: r.teams });
          setTeam(r.teams[0]!.id);
          return undefined;
        }
        const r = await api.board.syncConnect(projectId, { provider: kind, key, teamId: team, auto, pushExisting });
        if (!r.ok) return r.error;
        // Connected: the sheet turns into how it syncs.
        setLinear('');
        setJira({ site: '', email: '', token: '' });
        setYoutrack({ site: '', token: '' });
        onBack?.();
        return undefined;
      }}
    >
      <Field label="Tracker">
        <Segmented
          label="Tracker"
          radio
          value={kind}
          options={[
            { value: 'linear', label: 'Linear', mark: <TrackerLogo provider="linear" size={13} /> },
            { value: 'jira', label: 'Jira', mark: <TrackerLogo provider="jira" size={13} /> },
            { value: 'youtrack', label: 'YouTrack', mark: <TrackerLogo provider="youtrack" size={13} /> },
          ]}
          onChange={(v) => {
            setKind(v);
            setTouched(false);
            edited();
          }}
        />
      </Field>
      {kind === 'linear' ? (
        <LinearFields value={linear} onChange={(v) => {
            setLinear(v);
            edited();
          }} problem={touched ? problem : undefined} checked={found ? found.workspace ?? '' : undefined} onBlur={() => setTouched(true)} />
      ) : kind === 'jira' ? (
        <JiraFields value={jira} onChange={(v) => {
            setJira(v);
            edited();
          }} problem={touched ? problem : undefined} checked={found ? found.workspace ?? '' : undefined} onBlur={() => setTouched(true)} />
      ) : (
        <YouTrackFields value={youtrack} onChange={(v) => {
            setYoutrack(v);
            edited();
          }} problem={touched ? problem : undefined} checked={found ? found.workspace ?? '' : undefined} onBlur={() => setTouched(true)} />
      )}
      {found ? (
        <>
          <Field label={words.group} htmlFor="sync-team" hint="Its issues and this project’s tasks are kept in step.">
            <Popup id="sync-team" label={words.group} value={team} options={found.teams.map((t) => ({ value: t.id, label: `${t.name} (${t.key})` }))} onChange={setTeam} />
          </Field>
          <div className={s.options}>
            <Checkbox checked={auto} onChange={setAuto} label="Autosync" detail="Every minute, and moments after a change here" />
            <Checkbox checked={pushExisting} onChange={setPushExisting} label="Also send this project’s open tasks" detail={`Otherwise only tasks made from now on go to ${label}`} />
          </div>
        </>
      ) : (
        <div className={s.howto}>
          <span>Don’t have a {words.secret} yet?</span>
          <button type="button" className={f.linkButton} onClick={() => void openExternal(words.keyUrl)}>
            {words.make}
            <Icon name="forward" size={10} />
          </button>
        </div>
      )}
    </FormSheet>
  );
}

/** Show or hide what's typed in a secret field. */
function RevealButton({ reveal, onToggle, what }: { reveal: boolean; onToggle: () => void; what: string }) {
  return (
    <button type="button" className={s.reveal} aria-label={reveal ? `Hide ${what}` : `Show ${what}`} aria-pressed={reveal} onClick={onToggle}>
      <Icon name="eye" size={13} />
    </button>
  );
}

interface FieldsProps<T> {
  readonly value: T;
  readonly onChange: (v: T) => void;
  /** What's wrong, once it's been left. */
  readonly problem: string | undefined;
  /** The workspace it was checked against ('' none named); undefined: not checked yet. */
  readonly checked: string | undefined;
  readonly onBlur: () => void;
}

function LinearFields({ value, onChange, problem, checked, onBlur }: FieldsProps<string>) {
  const [reveal, setReveal] = useState(false);
  return (
    <Field
      label="API key"
      htmlFor="linear-key"
      error={problem}
      hint={checked !== undefined ? `Checked${checked ? `: ${checked}` : ''}.` : 'Starts with lin_api_. Linear › Settings › Security & access › Personal API keys.'}
      aside={<RevealButton reveal={reveal} onToggle={() => setReveal(!reveal)} what="key" />}
    >
      <TextInput id="linear-key" type={reveal ? 'text' : 'password'} mono placeholder="lin_api_…" value={value} invalid={Boolean(problem)} onChange={onChange} onBlur={onBlur} data-autofocus autoCapitalize="off" autoCorrect="off" />
    </Field>
  );
}

function JiraFields({ value, onChange, problem, checked, onBlur }: FieldsProps<JiraTyped>) {
  const [reveal, setReveal] = useState(false);
  return (
    <>
      <Field label="Site" htmlFor="jira-site" hint={checked !== undefined ? `Checked${checked ? `: ${checked}` : ''}.` : 'Where your Jira is, like acme.atlassian.net.'}>
        <TextInput id="jira-site" placeholder="acme.atlassian.net" value={value.site} onChange={(site) => onChange({ ...value, site })} data-autofocus autoCapitalize="off" autoCorrect="off" />
      </Field>
      <Field label="Email" htmlFor="jira-email">
        <TextInput id="jira-email" type="email" placeholder="you@acme.com" value={value.email} onChange={(email) => onChange({ ...value, email })} autoCapitalize="off" autoCorrect="off" />
      </Field>
      <Field label="API token" htmlFor="jira-token" error={problem} hint="Atlassian account › Security › API tokens." aside={<RevealButton reveal={reveal} onToggle={() => setReveal(!reveal)} what="token" />}>
        <TextInput id="jira-token" type={reveal ? 'text' : 'password'} mono placeholder="ATATT…" value={value.token} invalid={Boolean(problem)} onChange={(token) => onChange({ ...value, token })} onBlur={onBlur} autoCapitalize="off" autoCorrect="off" />
      </Field>
    </>
  );
}

function YouTrackFields({ value, onChange, problem, checked, onBlur }: FieldsProps<YouTrackTyped>) {
  const [reveal, setReveal] = useState(false);
  return (
    <>
      <Field label="Address" htmlFor="youtrack-site" hint={checked !== undefined ? `Checked${checked ? `: ${checked}` : ''}.` : 'Where your YouTrack is, in the cloud or on your own server. Include its path, if it has one.'}>
        <TextInput id="youtrack-site" placeholder="acme.youtrack.cloud" value={value.site} onChange={(site) => onChange({ ...value, site })} data-autofocus autoCapitalize="off" autoCorrect="off" />
      </Field>
      <Field label="Token" htmlFor="youtrack-token" error={problem} hint="Your avatar › Profile › Account Security › New token, with the YouTrack scope." aside={<RevealButton reveal={reveal} onToggle={() => setReveal(!reveal)} what="token" />}>
        <TextInput id="youtrack-token" type={reveal ? 'text' : 'password'} mono placeholder="perm-…" value={value.token} invalid={Boolean(problem)} onChange={(token) => onChange({ ...value, token })} onBlur={onBlur} autoCapitalize="off" autoCorrect="off" />
      </Field>
    </>
  );
}

function Connected({ projectId, name, sync, onChange, onInvite, close }: { projectId: string; name: string; sync: ProjectSync; onChange: () => void; onInvite: () => void; close: () => void }) {
  const api = useApi();
  const [confirm, setConfirm] = useState(false);
  // Made through this tracker project: it ends with the sync.
  const teamToo = useApp((st) => teammatesOf(st.team, projectId).some((m) => m.tasksOnly));
  const label = PROVIDER_INFO[sync.provider].label;
  const words = WORDS[sync.provider];
  if (confirm) {
    return (
      <Alert
        title={`Stop syncing ${name} with ${label}?`}
        message={`Beluga forgets the key, and tasks here stay as they are, unlinked. Nothing in ${label} changes.${teamToo ? ` You also leave the team on ${sync.team}.` : ''}`}
        tone="danger"
        confirm={{
          label: 'Disconnect',
          destructive: true,
          onClick: () => {
            void api.board.syncDisconnect(projectId);
            close();
          },
        }}
        onCancel={() => setConfirm(false)}
      />
    );
  }
  return (
    <FormSheet
      title={`${name} syncs with ${label}`}
      mark={<TrackerLogo provider={sync.provider} size={20} />}
      intro={
        <span className={s.team}>
          {sync.workspace ? `${sync.workspace} · ` : ''}
          {sync.team} <span className={s.teamKey}>{sync.teamKey}</span>
        </span>
      }
      submitLabel="Done"
      hideSubmit
      cancelLabel="Done"
      width={480}
      onSubmit={() => undefined}
      onCancel={close}
      footer={
        <>
          <button type="button" className={f.linkDanger} onClick={() => setConfirm(true)}>
            Disconnect…
          </button>
          <button type="button" className={f.linkButton} onClick={onChange}>
            {words.change}
          </button>
        </>
      }
    >
      <div className={cx(s.status, sync.syncing && s.busy)} aria-live="polite">
        <span className={s.count}>
          {sync.linked} {sync.linked === 1 ? 'task' : 'tasks'} linked
        </span>
        <span className={s.meta}>
          {sync.syncing ? (sync.again ? 'Syncing… then once more' : 'Syncing…') : sync.syncedAt ? `Synced ${ago(sync.syncedAt)}` : 'Not synced yet'}
          {/* While it syncs, a press queues one more sync after this one. */}
          <button type="button" className={f.linkButton} disabled={Boolean(sync.again)} onClick={() => void api.board.syncNow(projectId)}>
            Sync Now
          </button>
        </span>
      </div>
      {sync.error ? (
        <div className={s.problem} role="status">
          <Icon name="alert" size={13} />
          <span>{sync.error.message}</span>
          {sync.error.code === 'auth' ? (
            <button type="button" className={f.linkButton} onClick={onChange}>
              Connect a New Key…
            </button>
          ) : null}
        </div>
      ) : null}
      <Checkbox checked={sync.auto} onChange={(on) => void api.board.syncAuto(projectId, on)} label="Autosync" detail="Every minute, and moments after a change here. Off: only when you press Sync Now." />
      <div className={s.peopleRow}>
        <span>
          <span className={s.peopleTitle}>People on {sync.team}</span>
          <span className={s.peopleHint}>Friends who sync it too are offered a team-up by themselves. Invite the others to Beluga.</span>
        </span>
        <Button size="small" icon="people" onClick={onInvite}>
          Invite People…
        </Button>
      </div>
      <div className={s.note}>Kept in step: {words.kept}. When both sides change the same thing, the newer change wins. On a team board, teammates can sync it too: a task goes to {label} once, whoever’s computer sends it.</div>
    </FormSheet>
  );
}
