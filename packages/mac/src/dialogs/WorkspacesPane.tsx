import { useEffect, useState } from 'react';
import { FETCH_EVERY_CHOICES, FETCH_EVERY_DEFAULT, fetchEveryWords } from '@beluga/shared/background-fetch.js';
import { PR_TITLE_RULE_MAX, WORKTREE_NAME_RULE_MAX } from '@beluga/shared/naming.js';
import { baseName } from '@beluga/shared/os-path.js';
import { BRANCH_PREFIX_RE } from '@beluga/shared/settings-schema.js';
import { Button } from '../components/ui.js';
import { useApi, useApp } from '../lib/beluga.js';
import { Group, Row, Select, Switch } from './settings-controls.js';
import s from './settings.module.css';

/** Projects you hid from the sidebar, each with Show (it comes back where it was). Nothing hidden: no group. */
function HiddenProjectsGroup() {
  const api = useApi();
  const hidden = useApp((st) => st.hiddenProjects);
  if (!hidden.length) return null;
  return (
    <Group title="Hidden projects">
      {hidden.map((root) => (
        <Row key={root} label={baseName(root) || root} detail={root}>
          <Button onClick={() => void api.workspaces.showProject(root)} aria-label={`Show ${baseName(root) || root}`}>
            Show
          </Button>
        </Row>
      ))}
    </Group>
  );
}

/** What new worktrees' branches start with: saved when you leave the field, if git would take it. */
function BranchPrefixRow() {
  const api = useApi();
  const saved = useApp((st) => st.prefs.branchPrefix);
  const [value, setValue] = useState(saved);
  useEffect(() => setValue(saved), [saved]);
  const ok = BRANCH_PREFIX_RE.test(value);
  const save = (): void => {
    if (ok && value !== saved) void api.session.setPrefs({ branchPrefix: value });
  };
  return (
    <Row label="Branch prefix" detail={ok ? `New branches look like ${value}fix-login.` : 'Use letters, digits and . _ - / only.'}>
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input aria-label="Branch prefix" className={s.text} value={value} placeholder="none" spellCheck={false} onChange={(e) => setValue(e.target.value.trim())} onBlur={save} />
      </form>
    </Row>
  );
}

/** How new worktrees are named from their first message, in your words (BLG-1230): saved when you leave the field; empty: no rule. */
function WorktreeNameRow() {
  const api = useApi();
  const saved = useApp((st) => st.prefs.worktreeNameRule) ?? '';
  const [value, setValue] = useState(saved);
  useEffect(() => setValue(saved), [saved]);
  const save = (): void => {
    const next = value.trim().slice(0, WORKTREE_NAME_RULE_MAX);
    if (next !== saved) void api.session.setPrefs({ worktreeNameRule: next || null });
  };
  return (
    <Row label="Worktree names" detail="Your rule for names, like “Start with fix, feat or chore”.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input aria-label="Worktree names" className={s.text} value={value} maxLength={WORKTREE_NAME_RULE_MAX} placeholder="No rule" spellCheck={false} onChange={(e) => setValue(e.target.value)} onBlur={save} />
      </form>
    </Row>
  );
}

/** How your agent titles pull requests, in your words (BLG-1033): saved when you leave the field; empty: no rule. */
function PrTitleRow() {
  const api = useApi();
  const saved = useApp((st) => st.prefs.prTitleRule) ?? '';
  const [value, setValue] = useState(saved);
  useEffect(() => setValue(saved), [saved]);
  const save = (): void => {
    const next = value.trim().slice(0, PR_TITLE_RULE_MAX);
    if (next !== saved) void api.session.setPrefs({ prTitleRule: next || null });
  };
  return (
    <Row label="Pull request titles" detail="Your rule for titles, like “feat(scope): summary”.">
      <form
        onSubmit={(e) => {
          e.preventDefault();
          save();
        }}
      >
        <input aria-label="Pull request titles" className={s.text} value={value} maxLength={PR_TITLE_RULE_MAX} placeholder="No rule" spellCheck={false} onChange={(e) => setValue(e.target.value)} onBlur={save} />
      </form>
    </Row>
  );
}

/** When done (BLG-973): where new worktrees' work goes when no pick comes with one. A project can set its own (Project Settings). */
function WhenDoneRow() {
  const api = useApi();
  const pick = useApp((st) => st.prefs.whenDone ?? 'branch');
  return (
    <Row label="When done" detail="Where the work goes when its agent finishes.">
      <Select
        label="When done"
        value={pick}
        onChange={(v) => void api.session.setPrefs({ whenDone: v === 'land' ? 'land' : 'branch' })}
        options={[
          { value: 'branch', label: 'On its branch (default)' },
          { value: 'land', label: 'Straight to main' },
        ]}
      />
    </Row>
  );
}

/** How often Beluga fetches each project on its own (#479): presets, plus a pace set some other way. */
function FetchEveryRow() {
  const api = useApi();
  const every = useApp((st) => st.prefs.fetchEvery ?? FETCH_EVERY_DEFAULT);
  const choices = FETCH_EVERY_CHOICES.includes(every) ? FETCH_EVERY_CHOICES : [...FETCH_EVERY_CHOICES, every].sort((a, b) => a - b);
  const detail = every === 0 ? 'Projects fetch only when you click Fetch or Update main.' : 'Pick Never if your git keys ask each time.';
  return (
    <Row label="Fetch in the background" detail={detail}>
      <Select
        label="Fetch in the background"
        value={String(every)}
        onChange={(v) => void api.session.setPrefs({ fetchEvery: Number(v) })}
        options={choices.map((m) => ({ value: String(m), label: m === FETCH_EVERY_DEFAULT ? `${fetchEveryWords(m)} (default)` : fetchEveryWords(m) }))}
      />
    </Row>
  );
}

/** Settings › Workspaces: how worktrees start, how git stays current, and pull requests. */
export function WorkspacesPane() {
  const api = useApi();
  const p = useApp((st) => st.prefs);
  return (
    <>
      <Group title="New chats and worktrees">
        <Row label="Run setup in new worktrees" detail="The project’s setup command, like npm install.">
          <Switch label="Auto setup" on={p.autoSetup} onChange={(v) => void api.session.setPrefs({ autoSetup: v })} />
        </Row>
        <Row label="Name chats automatically" detail="Names you type stay.">
          <Switch label="Name chats automatically" on={p.nameChats} onChange={(v) => void api.session.setPrefs({ nameChats: v })} />
        </Row>
        <WorktreeNameRow />
        <BranchPrefixRow />
        <WhenDoneRow />
      </Group>
      <Group title="Git">
        <FetchEveryRow />
        <Row label="Update main on its own" detail="When nothing of yours is in the way.">
          <Switch label="Update main on its own" on={p.autoUpdateMain} onChange={(v) => void api.session.setPrefs({ autoUpdateMain: v })} />
        </Row>
      </Group>
      <Group title="Pull requests">
        <PrTitleRow />
        <Row label="Open a pull request when work is ready" detail="Opens a draft when the task moves to In Review.">
          <Switch label="Open a pull request when work is ready" on={p.prOnReview} onChange={(v) => void api.session.setPrefs({ prOnReview: v })} />
        </Row>
        <Row label="Keep open pull requests current" detail="Your agent pushes its commits to the open pull request.">
          <Switch label="Keep open pull requests current" on={p.pushToPr} onChange={(v) => void api.session.setPrefs({ pushToPr: v })} />
        </Row>
      </Group>
      <HiddenProjectsGroup />
    </>
  );
}
