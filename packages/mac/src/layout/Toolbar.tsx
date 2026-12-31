import { botOf } from '@beluga/core/sentinel/bot.js';
import { agentLabel } from '@beluga/shared/agent-label.js';
import { agentMark } from '@beluga/shared/agent-marks.js';
import { planForHome } from '@beluga/core/plans/model.js';
import { ASSISTANT_TITLE, THIS_COMPUTER } from '@beluga/shared/assistant.js';
import { type ReactNode, useContext, useEffect, useRef, useState } from 'react';
import { agentOfWorktree, agentTitle, isAgentWorktree } from '../claude-code/subagents-model.js';
import { activityOf, chatWorktreesOf, findWorkspace, severalWorktreesOf, stateOf } from '@beluga/ui/workspace-models.js';
import { describePr } from '@beluga/shared/format.js';
import { Icon } from '../components/Icon.js';
import { useContinueOn } from '../machines/continue-on.js';
import { ActionsDropdown } from '../components/SpecMenu.js';
import { Button, Dot, IconButton, Segmented, Tip, cx } from '../components/ui.js';
import { ConvoSwitch, SWITCH_ICONS_W, SWITCH_W } from '../agent-term/ConvoSwitch.js';
import { terminalCapable } from '../lib/convo-mode.js';
import { useActions } from '../lib/actions.js';
import { AtHome, toast, useApp, useBeluga, useMachine } from '../lib/beluga.js';
import { MachineTag } from '../machines/MachineTag.js';
import { AskedTag } from '../machines/AskedBy.js';
import { sameDeep, sameFields } from '../lib/stable.js';
import type { AppState, View } from '@beluga/core/store.js';
import { type ToolAction, isPrStep, shortOf, toolbarActions } from './toolbar-actions.js';
import { type BranchFold, BranchControl, BranchPill, pillHidden, shortLabel, withDeploy } from './BranchControl.js';
import { SeveralControl } from './SeveralControl.js';
import { DeployPill, deployPillWidth } from '../deploy/DeployPill.js';
import { useDeploy } from '../deploy/use-deploy.js';
import { deployLive } from '@beluga/core/ci/deploy.js';
import { isPlanAction, runPlanAction } from '../lib/plan-task.js';
import { askBeforeWork } from '../lib/work-confirm.js';
import { getPrefs, setPrefs, usePrefs } from '../lib/prefs.js';
import { togglePanel, usePanelRuntime } from '../lib/panel.js';
import { besideable } from './split/split-model.js';
import { pickBeside, toggleFull } from './split/split-actions.js';
import { useSplitShowing } from './split/split-sync.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { projectColor } from '../lib/row-colors.js';
import { usePhoneLayout } from '../lib/phone-layout.js';
import { navBack, navForward, useNavAbility } from '../lib/nav.js';
import { FrameContext } from './frame.js';
import { panelFits } from '../lib/panel-model.js';
import { mod } from '../lib/system.js';
import { NotificationBell } from './NotificationCenter.js';
import { useConversationHeader } from '../network/ConversationHeader.js';
import { ContextNote } from '../chat/ContextMeter.js';
import { PeopleHere } from './PeopleHere.js';
import { ForkToMacButton } from '../dialogs/native/ForkToMacSheet.js';
import { shareWithTeamItems } from '../team/Team.js';
import { copyLinkItems } from './worktree-link.js';
import s from './Toolbar.module.css';
import { shortcutKeys } from '../lib/shortcuts.js';
import { projectsOf } from '../plans/plans-model.js';
import { friendWaits } from '../sentinel/friend/SideFriends.js';
import { sentinelSubtitle } from '../sentinel/sentinel-model.js';
import { CallButton } from '../call/CallStrip.js';
import { useProjectIcon } from '../lib/projects.js';
import { AppMenu, hasAppMenuButton } from './AppMenu.js';
import { ScreenProject } from '../plugins/ScreenTitle.js';
import { PluginButtons, PluginTabs } from '../plugins/PluginToolbar.js';
import { useToolbar } from '../plugins/toolbar.js';
import { setBuilder, useBuilder } from '../plugins/builder.js';
import { webServed } from '../lib/boot.js';
import { Slot } from '../plugins/slots.js';
import { DraftWorktreeSubtitle } from '../chat/WorktreeDraft.js';

/** Room the title keeps, and the window buttons on the right (search, bell, panel). */
const TITLE_MIN = 210;
const RIGHT_FIXED = 3 * 30 + 16;
/** Back and forward, before the title. */
const NAV_W = 2 * 30;
/** The least a chat's title keeps beside its worktrees' button, and that button without its words (icon, padding, menu, ⋯). */
const CHAT_TITLE_MIN = 210;
const SEVERAL_W = 120;
const FOLDS: BranchFold[] = ['none', 'pill', 'all'];

const TITLES: Partial<Record<string, string>> = { overview: 'Overview', search: 'Search', usage: 'Usage', terminal: 'Terminal', files: 'Files', draft: 'New chat', draft_worktree: 'New worktree', claude_code: 'Activity', requests: 'Requests', tasks: 'Tasks', worktrees: 'Worktrees' };

/** How wide the toolbar is (buttons that don't fit move under ⋯). */
function useToolbarWidth(): [React.RefObject<HTMLElement | null>, number] {
  const ref = useRef<HTMLElement | null>(null);
  const [width, setWidth] = useState(1000);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setWidth(e?.contentRect.width ?? 1000));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width];
}

/** Search every conversation, from any view (⇧⌘F; ⌘F finds in what's open). */
function SearchButton() {
  const actions = useActions();
  const on = useApp((st) => st.view.kind === 'search');
  return <IconButton size="large" icon="search" label="Search" keys={shortcutKeys('find')} active={on} onClick={() => actions.run({ type: 'view', view: { kind: 'search' } })} />;
}

/**
 * A project's name in the header, with its own icon small before it when it has one (no letter
 * tile: without an icon the name reads as it always did). `crumb` is the "project ›" before a page's name.
 */
function ProjectName({ id, name, crumb = true }: { id: string; name: string; crumb?: boolean }) {
  const icon = useProjectIcon(id);
  // Chats side by side (BLG-1498): the focused pane's own badge, so the bar says which chat it's about.
  const split = useSplitShowing();
  const colors = usePrefs().rowColors;
  return (
    <span className={crumb ? s.crumb : s.name}>
      {icon ? <img className={s.projectIcon} src={icon} alt="" draggable={false} /> : split ? <span className={s.projectTile}><ProjectIcon id={id} name={name} size={14} color={projectColor(colors, id)} /></span> : null}
      {name}
    </span>
  );
}

/**
 * Split: a chat to open beside this one (⌘K's list, its chats opening beside). With chats side by
 * side, Full Screen beside it. Only on a chat: elsewhere there's nothing to open beside.
 */
function SplitButtons({ view }: { view: View }) {
  const { ui, client } = useBeluga();
  const machine = useMachine();
  const showing = useSplitShowing();
  if (machine || (!showing && !besideable(view))) return null;
  return (
    <>
      <IconButton size="large" icon="splitView" label={showing ? 'Open another chat beside these' : 'Open a chat beside this one'} keys={shortcutKeys('split-open')} active={showing} onClick={() => pickBeside(ui.windowStore)} />
      {showing ? <IconButton size="large" icon="expand" label="Full Screen: the chats fill the window" keys={shortcutKeys('split-full')} onClick={() => toggleFull(client)} /> : null}
    </>
  );
}

/** Back and forward between pages, with what was open on each (⌘[ ⌘]; off with nowhere to go). */
function NavButtons() {
  const can = useNavAbility();
  return (
    <span className={s.nav} role="group" aria-label="Back and forward">
      <IconButton size="large" icon="back" label="Go back" keys={shortcutKeys('nav-back')} disabled={!can.back} onClick={() => void navBack()} />
      <IconButton size="large" icon="forward" label="Go forward" keys={shortcutKeys('nav-forward')} disabled={!can.forward} onClick={() => void navForward()} />
    </span>
  );
}

function Shell({ title, subtitle, center, right, headerRef }: { title: ReactNode; subtitle?: ReactNode; center?: ReactNode; right?: ReactNode; headerRef: React.RefObject<HTMLElement | null> }) {
  const prefs = usePrefs();
  const view = useApp((st) => st.view);
  // A plan's page has no panel: its chat is its right side (the plan's header shows and hides it, ⌥⌘0 too).
  // Nor do the pages that have the whole window (Tasks, a task, Sentinel): there the button isn't shown.
  const fits = panelFits(view);
  // A phone (BLG-6): the browser has back and forward of its own, and the drawer has the menu; the title gets the room.
  const phone = usePhoneLayout();
  // Work has the whole window: the toolbar starts at its left edge, as with the sidebar hidden.
  const wide = useContext(FrameContext).corner !== undefined;
  // Only what every view needs: search, what's new, the panel. The terminal (⌘J) is a panel tab,
  // and everything you can do is ⌘K and the menu bar.
  return (
    <header ref={headerRef} className={cx(s.toolbar, (!prefs.sidebar || wide) && s.noSidebar)} data-tauri-drag-region="deep">
      {prefs.sidebar && !(wide && hasAppMenuButton()) ? null : (
        <span className={s.lead}>
          {/* The sidebar's menu-bar button (a browser's), beside it while the sidebar is hidden. */}
          {phone ? null : <AppMenu />}
          {prefs.sidebar ? null : <IconButton size="large" icon="sidebar" label="Show sidebar" keys={shortcutKeys('toggle-sidebar')} onClick={() => setPrefs({ sidebar: true })} />}
        </span>
      )}
      {phone ? null : <NavButtons />}
      <div className={s.titles}>
        <div className={s.title}>
          <MachineTag />
          <AskedTag />
          {title}
        </div>
        {subtitle ? <div className={s.subtitle}>{subtitle}</div> : null}
      </div>
      <div className={s.center}>
        {center}
      </div>
      <div className={s.right}>
        {/* Whatever still doesn't fit is cut here, never the window buttons: the panel's toggle always shows where there's a panel. */}
        {right ? <div className={s.extra}>{right}</div> : null}
        {/* The window's own wherever you are: this Mac's search and one bell (BLG-790 brings every computer's). */}
        <AtHome>
          <SearchButton />
          <NotificationBell />
        </AtHome>
        <Slot name="toolbar.end" />
        {/* Chats side by side (BLG-1498): another chat beside this one; once they are, the window to themselves. */}
        {phone ? null : <SplitButtons view={view} />}
        {/* No panel here, no button for it: a button that can only say so is nothing to click. */}
        {fits ? (
          <IconButton size="large"
            icon="panelRight"
            label={prefs.inspector ? 'Hide the panel' : 'Show the panel: changes, files, terminal, info'}
            keys={shortcutKeys('toggle-inspector')}
            active={prefs.inspector}
            onClick={() => togglePanel(view)}
          />
        ) : null}
      </div>
    </header>
  );
}

/**
 * What the toolbar reads from the shared state: the slices it shows, and for a worktree its state
 * line and buttons worked out here, so a streamed step redraws the bar only when what it shows changes.
 */
function toolbarPick(full: AppState) {
  const view = full.view;
  const ws = view.kind === 'workspace' ? findWorkspace(full.projects, view.id) : undefined;
  const agent = ws ? isAgentWorktree(ws) : false;
  const act = ws && !agent ? activityOf(full.log, `ws:${ws.id}`) : undefined;
  const several = ws?.kind === 'chat' ? severalWorktreesOf(full.projects, ws) : [];
  return {
    view,
    ws,
    sub: ws && agent ? agentOfWorktree(full.claudeCode.sessions, ws) : undefined,
    made: ws && !agent ? { st: stateOf(full, ws, 0), tools: toolbarActions(full, ws), live: Boolean(act?.running || act?.awaiting) } : undefined,
    // A chat's worktrees: each with its own branch, pull request and merge.
    worktrees: ws?.kind === 'chat' ? chatWorktreesOf(full.projects, ws).map((w) => ({ ws: w, project: full.projects.find((p) => p.id === w.projectId)?.name ?? '', name: several.find((x) => x.ws.id === w.id)?.name, branch: toolbarActions(full, w).branch })) : [],
    projects: full.projects,
    plugins: full.plugins,
    prs: full.prs,
    plans: full.plans,
    shared: full.shared,
    peers: full.peers,
    friends: full.network.friends,
    room: full.room,
    sentinel: full.sentinel,
    whales: full.whales,
    board: full.board,
    team: full.team,
    members: full.members,
  };
}

/** The slices the same objects, and what was worked out from them the same plain data. */
function sameToolbar(a: ReturnType<typeof toolbarPick>, b: ReturnType<typeof toolbarPick>): boolean {
  const { sub: sa, made: ma, worktrees: wa, ...ra } = a;
  const { sub: sb, made: mb, worktrees: wb, ...rb } = b;
  return sameFields(ra, rb) && sameDeep(sa, sb) && sameDeep(ma, mb) && sameDeep(wa, wb);
}

export function Toolbar() {
  const [headerRef, width] = useToolbarWidth();
  const actions = useActions();
  const beluga = useBeluga();
  const { client } = beluga;
  const state = useApp(toolbarPick, sameToolbar);
  // Drawn again when a preference it reads changes (the Chat · Terminal · Both switch follows Settings › Terminal).
  const { termView, rowColors } = usePrefs();
  usePanelRuntime((r) => r.picked);
  const view = state.view;
  // Continue On ▸ another computer of yours (BLG-808).
  const continueItem = useContinueOn(view.kind === 'workspace' ? state.ws : undefined);
  // After its pull request merged: what runs on the merge commit, in place of "Merged".
  const deployed = useDeploy(view.kind === 'workspace' ? view.id : undefined);

  if (view.kind === 'workspace') {
    const ws = state.ws;
    if (!ws) return <Shell headerRef={headerRef} title="Workspace" />;
    const project = state.projects.find((p) => p.id === ws.projectId);
    // A sub-agent's own worktree is the agent: its name, no worktree actions (it's Claude's, not yours).
    if (isAgentWorktree(ws) || !state.made) {
      const sub = state.sub;
      return (
        <Shell
          headerRef={headerRef}
          title={
            <>
              {project?.root ? <ProjectName id={project.id} name={project.name} /> : null}
              <span className={s.name}>{sub ? agentTitle(sub.agent) : 'Sub-agent'}</span>
            </>
          }
          subtitle={<span className={s.meta}>Sub-agent · its own worktree{ws.branch ? ` · ${ws.branch}` : ''}</span>}
        />
      );
    }
    const { st } = state.made;
    const { branch: plainBranch, primary, more } = state.made.tools;
    const deploy = plainBranch && deployed.pr && deployed.projectId ? deployed.deploy : undefined;
    const deployFailed = deploy?.phase === 'failed';
    // Its width counts Fix Deploy when it leads.
    const branch = plainBranch && withDeploy(plainBranch, deployFailed);
    // A narrow window: the branch pill (beside the name)
    // keeps only its icon and number, then its step and the everyday action only their icons (words in their tips).
    const pillW = (fold: BranchFold): number => (deploy ? deployPillWidth(deploy, fold) : branch && !pillHidden(branch, fold) ? (fold === 'none' ? branch.label.length * 5.8 + 34 : 30) + (branch.pr ? 24 : 0) : 0);
    const stepW = (fold: BranchFold): number => (branch?.steps[0] ? (fold === 'all' ? shortLabel(branch.steps[0]).length * 7.4 + 42 : branch.steps[0].label.length * 7.4 + 42) + 34 : 0);
    const primaryW = (fold: BranchFold): number => (primary ? (fold === 'all' ? shortOf(primary).length * 7.4 + 48 : primary.label.length * 7.4 + 48) : 0);
    // The Chat · Terminal · Both switch (BLG-534): with its words while there's room, then its icons.
    const switchW = termView && terminalCapable(client.store.getState(), ws.id) ? (width >= 1180 ? SWITCH_W : SWITCH_ICONS_W) : 0;
    const fixedAt = (fold: BranchFold): number => TITLE_MIN + NAV_W + RIGHT_FIXED + switchW + pillW(fold) + stepW(fold) + primaryW(fold) + 34;
    const fold = FOLDS.find((f) => fixedAt(f) <= width) ?? 'all';
    const menu = more.flatMap((section, k) => section.map((a, i) => ({ a, separate: k > 0 && i === 0 })));
    // A team project's conversation is yours alone until you share it (core/team, BLG-226).
    const teamItems = shareWithTeamItems(state, client, ws.id, project?.id);
    // Copy Link, to mention it in another chat (BLG-878).
    const linkItems = copyLinkItems(ws, client);
    const run = (a: ToolAction): void => {
      if (a.disabled) return toast(client, a.hint, 'info');
      if (isPrStep(a.action)) return askBeforeWork(ws.id, a.action);
      if (isPlanAction(a.action)) return runPlanAction(client.store.getState(), ws.id, a.action, actions.run);
      actions.run({ type: 'ws', id: ws.id, action: a.action });
    };
    // A chat's several worktrees share one button; its words fold when the title would lose its room.
    const several = state.worktrees.flatMap((w) => (w.name ? [{ id: w.ws.id, projectId: w.ws.projectId, project: w.project, name: w.name, branch: w.branch }] : []));
    const severalRoom = width - (CHAT_TITLE_MIN + NAV_W + RIGHT_FIXED + switchW + 34 + SEVERAL_W);
    const pr = state.prs[ws.id];
    // Where the branch stands (Merged, Conflicts, its PR) is said once, by the branch pill beside the
    // name: the subtitle keeps to what Claude is doing, or what needs you.
    const live = !branch || state.made.live;
    return (
      <Shell
        headerRef={headerRef}
        title={
          <>
            {project?.root ? <ProjectName id={project.id} name={project.name} /> : null}
            <span className={s.name}>{ws.name}</span>
            {branch && deploy && deployed.pr && deployed.projectId ? (
              <span className={s.branchPill}>
                <DeployPill wsId={ws.id} deploy={deploy} pr={deployed.pr} projectId={deployed.projectId} into={branch.into} fold={fold} refresh={deployed.refresh} />
              </span>
            ) : branch ? (
              <span className={s.branchPill}>
                <BranchPill wsId={ws.id} branch={branch} fold={fold} />
              </span>
            ) : null}
          </>
        }
        subtitle={
          <>
            {live ? (
              <span className={cx(s.meta, s.metaState, s[`tone_${st.tone}`])}>
                <Dot tone={st.tone === 'claude' ? (ws.kind === 'worktree' ? 'worktree' : 'claude') : st.tone === 'muted' ? 'muted' : st.tone} live={st.tone === 'claude'} />
                {st.label}
              </span>
            ) : null}
            {/* Never cut: past 70% it's worth seeing (the branch and the rest give way). */}
            <ContextNote channel={`ws:${ws.id}`} className={s.meta} />
            {ws.branch ? (
              <span className={cx(s.meta, s.metaBranch)} title={ws.branch}>
                <Icon name="branch" size={11} />
                <span className={s.ellipsis}>{ws.branch}</span>
              </span>
            ) : ws.kind === 'chat' ? (
              <span className={s.meta}>{ws.turn ? (ws.turnAt === 'holding' ? `Has the main folder · ${ws.turn.branch}` : 'Waiting for the main folder') : ws.askOnly ? (planForHome(state.plans, `ws:${ws.id}`) ? 'The plan’s conversation · main folder' : 'Main folder') : 'Agent chat'}</span>
            ) : null}
            {pr && !branch ? (
              <span className={cx(s.meta, s.metaPr, pr.state === 'MERGED' && s.metaMerged)} title={describePr(pr)} data-pr-state={pr.state}>
                <Icon name={pr.state === 'MERGED' ? 'merge' : 'pr'} size={11} />
                <span className={s.ellipsis}>{pr.state === 'MERGED' ? `PR #${pr.number}` : describePr(pr)}</span>
              </span>
            ) : null}
          </>
        }
        center={switchW ? <ConvoSwitch wsId={ws.id} iconOnly={switchW === SWITCH_ICONS_W} /> : undefined}
        right={
          <>
            {/* Friends you shared it with over the network, each with how they're doing; nothing while it's only yours. */}
            <PeopleHere wsId={ws.id} />
            {plainBranch ? <BranchControl wsId={ws.id} branch={plainBranch} fold={fold} deployFailed={deployFailed} deployLive={deploy ? deployLive(deploy) : false} {...(ws.afterDeploy ? { afterDeploy: ws.afterDeploy.then } : {})} /> : null}
            {/* A chat's worktree: its project's icon, the name in its tip (unless the title already says it) and its branch control (pull request, merge, archive). */}
            {several.length ? (
              <SeveralControl chatId={ws.id} worktrees={several} room={severalRoom} />
            ) : (
              state.worktrees.map((w) =>
                w.branch ? (
                  <span key={w.ws.id} className={s.worktreeOfChat} data-worktree={w.ws.id} title={`${w.project}: worktree ${w.ws.name} (${w.ws.branch ?? w.ws.base ?? ''})`}>
                    {project?.root && w.ws.projectId === project.id ? null : (
                      <span className={s.worktreeProject} role="img" aria-label={w.project}>
                        <ProjectIcon id={w.ws.projectId} name={w.project} size={16} color={projectColor(rowColors, w.ws.projectId)} />
                      </span>
                    )}
                    <BranchPill wsId={w.ws.id} branch={w.branch} />
                    <BranchControl wsId={w.ws.id} branch={w.branch} fold="all" />
                  </span>
                ) : null,
              )
            )}
            {primary ? (
              <Tip label={fold === 'all' ? `${primary.label}: ${primary.hint}` : primary.hint} keys={primary.keys}>
                <span className={s.primaryWrap}>
                  <Button size="large" variant={primary.action === 'merge' ? 'merge' : 'primary'} icon={primary.icon} aria-label={fold === 'all' ? primary.label : undefined} className={cx(s.primary, primary.tone === 'error' && s.primaryError)} aria-disabled={primary.disabled} data-tool={primary.action} data-tool-ws={ws.id} onClick={() => run(primary)}>
                    {fold === 'all' ? shortOf(primary) : primary.label}
                  </Button>
                </span>
              </Tip>
            ) : null}
            <span className={s.tools} role="group" aria-label="Workspace actions">
              {more.length || teamItems.length || continueItem || linkItems.length ? (
                <ActionsDropdown items={[...menu.map(({ a, separate }) => ({ label: a.label, icon: a.icon, hint: a.disabled ? a.hint : undefined, keys: a.keys, disabled: a.disabled, danger: a.danger, separate, onSelect: () => requestAnimationFrame(() => run(a)) })), ...teamItems, ...(continueItem ? [continueItem] : []), ...linkItems]}>
                  <IconButton size="large" icon="more" label="More for this workspace" data-tool="more" data-tool-ws={ws.id} />
                </ActionsDropdown>
              ) : null}
            </span>
            <span className={s.divider} />
          </>
        }
      />
    );
  }

  if (view.kind === 'shared') {
    const w = state.shared.find((x) => x.id === view.id);
    const ui = beluga.ui;
    const owner = state.peers.find((p) => p.peerId === view.owner)?.name ?? state.friends.find((f) => f.peerId === view.owner)?.name ?? 'Someone';
    return (
      <Shell
        headerRef={headerRef}
        title={w?.name ?? 'Shared workspace'}
        // Whose machine and which agent runs there: the owner's (BLG-448), never yours.
        subtitle={
          <span className={s.meta}>
            {w?.chat ? `${owner}'s chat ·` : `${owner}'s ${w?.project ?? 'project'} ·`}
            <Icon name={agentMark(w?.agent)} size={11} />
            {`${agentLabel(w?.agent, owner, false, { model: true })} on their computer · ${w?.role === 'contribute' ? 'you can work here' : 'you’re following along'}`}
          </span>
        }
        // A friend's plain chat has no project folder: no Files, no Diff (its Scratch is in the panel).
        center={
          w?.chat ? undefined : (
            <Segmented size="large"
              label="Views"
              value={view.tab === 'terminal' ? 'files' : view.tab}
              onChange={(tab) => actions.run({ type: 'open_shared', owner: view.owner, id: view.id, tab })}
              options={[
                { value: 'chat', label: 'Chat', icon: 'chat' },
                { value: 'files', label: 'Files', icon: 'folder', hint: 'Browse and search the files' },
                { value: 'diff', label: 'Diff', icon: 'diff' },
              ]}
            />
          )
        }
        right={
          <>
            <ForkToMacButton owner={view.owner} wsId={view.id} />
            <PeopleHere wsId={view.id} />
            <IconButton size="large" icon="people" label={`About ${w?.name ?? 'this workspace'}: who's here, leave`} onClick={() => ui.openMenu({ kind: 'shared', owner: view.owner, id: view.id })} />
          </>
        }
      />
    );
  }

  if (view.kind === 'conversation') return <ConversationBar id={view.id} headerRef={headerRef} />;

  if (view.kind === 'assistant') {
    return <Shell headerRef={headerRef} title={<span className={s.name}>{ASSISTANT_TITLE}</span>} subtitle={<span className={s.meta}>Your agent for {THIS_COMPUTER} as a whole</span>} />;
  }

  if (view.kind === 'room') {
    // The room's group chat (BLG-871: no page while you're alone), and its call (BLG-716) while there's someone to call.
    const solo = state.peers.length <= 1;
    return <Shell headerRef={headerRef} title={state.room || 'Group chat'} subtitle={<span className={s.meta}>{solo ? 'Everyone else has left the room' : `${state.peers.length} people · everyone’s agent can join in`}</span>} right={solo ? undefined : <CallButton id="room" label="the Room" />} />;
  }

  if (view.kind === 'draft' || view.kind === 'draft_worktree') {
    const project = state.projects.find((p) => p.id === view.projectId && p.root);
    const worktree = view.kind === 'draft_worktree';
    return (
      <Shell
        headerRef={headerRef}
        title={
          <>
            {project ? <ProjectName id={project.id} name={project.name} /> : null}
            <span className={s.name}>{worktree ? 'New Worktree' : 'New Chat'}</span>
          </>
        }
        subtitle={<span className={s.meta}>{worktree ? <DraftWorktreeSubtitle projectId={view.projectId} /> : project ? `Your agent works in ${project.name}’s main folder` : 'Nothing is created until you send the first message'}</span>}
      />
    );
  }

  // The pod's tabs say Pod, with how it's doing.
  const making = view.kind === 'sentinel' && Boolean(view.making);
  if ((view.kind === 'sentinel' && !making) || view.kind === 'dashboard' || (view.kind === 'sentinel_chat' && !view.about)) {
    return <Shell headerRef={headerRef} title={<span className={s.name}>Pod</span>} subtitle={<span className={s.meta}>{sentinelSubtitle(state.sentinel, friendWaits(state.whales, state.sentinel.items).length)}</span>} />;
  }

  if (making || view.kind === 'sentinel_page' || view.kind === 'sentinel_run' || view.kind === 'sentinel_chat') {
    const run = view.kind === 'sentinel_run' ? state.sentinel.runs.find((r) => r.id === view.runId) : undefined;
    const item = state.sentinel.items.find((x) => x.id === (view.kind === 'sentinel_page' ? view.id : view.kind === 'sentinel_chat' ? view.about : run?.sentinelId));
    return (
      <Shell
        headerRef={headerRef}
        title={
          <>
            <button type="button" className={cx(s.crumb, s.crumbTo)} title="All Whales" onClick={() => actions.run({ type: 'view', view: { kind: 'sentinel' } })}>
              Pod
            </button>
            <span className={s.name}>{view.kind === 'sentinel_run' ? `${item?.name ?? 'A whale'} · Run` : making ? 'New Whale' : item ? botOf(item).name : 'Everyone'}</span>
          </>
        }
      />
    );
  }

  if (view.kind === 'tasks') {
    // One project's tasks (its name is the switcher at the top of the view).
    return <Shell headerRef={headerRef} title={<span className={s.name}>Tasks</span>} />;
  }

  if (view.kind === 'plans') return <Shell headerRef={headerRef} title={<span className={s.name}>Plans</span>} />;

  if (view.kind === 'queue') return <Shell headerRef={headerRef} title={<span className={s.name}>Queue</span>} subtitle={<span className={s.meta}>What runs and waits on your factory</span>} />;

  if (view.kind === 'issues') return <Shell headerRef={headerRef} title={<span className={s.name}>Issues</span>} subtitle={<span className={s.meta}>From GitHub · your agent investigates, fixes, or writes them up as tasks</span>} />;

  if (view.kind === 'pulls') return <Shell headerRef={headerRef} title={<span className={s.name}>Pull Requests</span>} subtitle={<span className={s.meta}>From GitHub · anyone’s open pull requests, each one a worktree away</span>} />;

  if (view.kind === 'actions') return <Shell headerRef={headerRef} title={<span className={s.name}>Actions</span>} subtitle={<span className={s.meta}>From GitHub · runs as they go, and each workflow as a graph</span>} />;

  if (view.kind === 'gh_run') {
    const project = state.projects.find((p) => p.id === view.projectId);
    return (
      <Shell
        headerRef={headerRef}
        title={
          <>
            {project ? <ProjectName id={project.id} name={project.name} /> : <span className={s.crumb}>Actions</span>}
            <span className={s.name}>Workflow Run</span>
          </>
        }
      />
    );
  }

  if (view.kind === 'gh_issue') {
    const project = state.projects.find((p) => p.id === view.projectId);
    return (
      <Shell
        headerRef={headerRef}
        title={
          <>
            {project ? <ProjectName id={project.id} name={project.name} /> : <span className={s.crumb}>Issues</span>}
            <span className={s.name}>Issue #{view.number}</span>
          </>
        }
      />
    );
  }

  if (view.kind === 'plan') {
    const plan = state.plans.plans.find((x) => x.id === view.id);
    // Where it runs: its project (in several, the page says which task runs where), and the branch its work comes together on (the panel's Info used to say).
    const places = plan ? projectsOf(plan) : [];
    const project = places.length === 1 ? state.projects.find((p) => p.id === places[0]) : undefined;
    const branch = plan?.branch ?? (plan?.home.startsWith('ws:') ? findWorkspace(state.projects, plan.home.slice(3))?.branch : undefined) ?? project?.base;
    return (
      <Shell
        headerRef={headerRef}
        title={
          <>
            {project ? <ProjectName id={project.id} name={project.name} /> : <span className={s.crumb}>Plans</span>}
            <span className={s.name}>Plan</span>
          </>
        }
        {...(branch ? { subtitle: branch } : {})}
      />
    );
  }

  if (view.kind === 'task') {
    const issue = state.board.issues.find((i) => i.id === view.id);
    const project = issue ? state.projects.find((p) => p.id === issue.projectId) : undefined;
    return (
      <Shell
        headerRef={headerRef}
        title={
          <>
            {project ? <ProjectName id={project.id} name={project.name} /> : <span className={s.crumb}>Tasks</span>}
            <span className={s.name}>{issue?.key ?? 'Task'}</span>
          </>
        }
        subtitle={issue ? <span className={s.meta}>{issue.title}</span> : undefined}
      />
    );
  }

  if (view.kind === 'project') {
    const project = state.projects.find((p) => p.id === view.id);
    if (view.page === 'history') {
      return (
        <Shell
          headerRef={headerRef}
          title={
            <>
              {project ? <ProjectName id={project.id} name={project.name} /> : null}
              <span className={s.name}>History</span>
            </>
          }
          subtitle={<span className={s.meta}>Who committed what, and when · every branch</span>}
        />
      );
    }
    return <Shell headerRef={headerRef} title={project ? <ProjectName id={project.id} name={project.name} crumb={false} /> : 'Project'} subtitle={<span className={s.meta}>{project?.scripts?.copy?.mode === 'turns' ? 'Tasks take turns in the main folder, one at a time' : 'Work happens in worktrees · the main folder is for questions'}</span>} />;
  }

  if (view.kind === 'plugin') return <PluginBar view={view} plugins={state.plugins} projects={state.projects} headerRef={headerRef} />;

  return <Shell headerRef={headerRef} title={TITLES[view.kind] ?? 'Beluga'} />;
}

/** A plugin's screen: its project and name, and what its page put here (`beluga.toolbar`). Its plugins are the window's (a page on another computer has none). */
function PluginBar({ view, plugins, projects, headerRef }: { view: Extract<View, { kind: 'plugin' }>; plugins: AppState['plugins']; projects: AppState['projects']; headerRef: React.RefObject<HTMLElement | null> }) {
  const toolbar = useToolbar(view.plugin, view.screen);
  const changing = useBuilder(view.plugin);
  const plugin = plugins.items.find((p) => p.id === view.plugin);
  const screen = plugin?.manifest?.screens.find((x) => x.id === view.screen);
  const project = view.projectId ? projects.find((p) => p.id === view.projectId) : undefined;
  const picker = project && screen && screen.layout !== 'beside';
  const title = screen?.title ?? plugin?.name ?? 'Plugin';
  return (
    <Shell
      headerRef={headerRef}
      title={
        <span className={cx(picker && s.atMiddle)}>
          {picker ? <ScreenProject plugin={view.plugin} screen={screen} project={project} projects={projects} /> : project ? <ProjectName id={project.id} name={project.name} /> : null}
          {/* Its tabs say what it is. */}
          {picker && toolbar?.tabs.length ? null : <span className={s.name}>{toolbar?.title || title}</span>}
        </span>
      }
      {...(screen?.subtitle ? { subtitle: <span className={s.meta}>{screen.subtitle}</span> } : {})}
      {...(toolbar?.tabs.length ? { center: <PluginTabs toolbar={toolbar} title={title} /> } : {})}
      right={
        <>
          {toolbar?.buttons.length ? <PluginButtons toolbar={toolbar} /> : null}
          {plugin && !webServed() ? <IconButton size="large" icon="wand" label={`Change ${plugin.name}`} active={changing} onClick={() => setBuilder(plugin.id, !changing)} /> : null}
        </>
      }
    />
  );
}

/** A conversation with friends or a group: who it's with, their status, the group's people. */
function ConversationBar({ id, headerRef }: { id: string; headerRef: React.RefObject<HTMLElement | null> }) {
  const parts = useConversationHeader(id);
  return <Shell headerRef={headerRef} title={parts.title} subtitle={parts.subtitle} right={parts.right} />;
}
