/**
 * The menu bar, for a browser (docs/web.md): a page has no menu bar, so a button at the top of
 * the sidebar holds what the Mac's menu bar holds (src-tauri/src/menu.rs), Settings first. Each
 * row is a menu-bar id, run by `runMenuItem` as the menu bar's own click is.
 *
 * Left out: what does nothing in a browser (Check for Updates, the Window menu, Quit, Open the
 * Log, which opens a folder on the server) and what the toolbar already shows for the screen in
 * front (the Conversation and Workspace menus).
 */
export interface AppMenuRow {
  /** The menu-bar id it runs; none for a submenu. */
  readonly id?: string;
  readonly label: string;
  /** Starts a new group (a line above it). */
  readonly separate?: boolean;
  readonly submenu?: readonly AppMenuRow[];
  /** The icon macOS gives the row (Windows' menu only). */
  readonly icon?: 'info' | 'hideWindow' | 'undo' | 'redo' | 'cut' | 'copy' | 'paste' | 'selectAll' | 'minus' | 'square';
  /** Its key when it's fixed: not one of Settings › Keyboard's. */
  readonly keys?: string;
}

export type Appearance = 'system' | 'light' | 'dark';

const row = (id: string, label: string, separate?: boolean): AppMenuRow => (separate ? { id, label, separate } : { id, label });

const FILE: readonly AppMenuRow[] = [
  row('new-chat', 'New Chat'),
  row('new-worktree', 'New Worktree (No Chat)…'),
  row('add-project', 'Add Project…'),
  row('share-folder', 'Share a Folder…', true),
  row('invite', 'Invite…'),
  row('add-friend', 'Add a Friend…', true),
  row('new-group', 'New Channel…'),
  row('onboarding', 'Onboard Again…', true),
];

const APPEARANCE: readonly AppMenuRow[] = [row('appearance-system', 'Match the System'), row('appearance-light', 'Light'), row('appearance-dark', 'Dark')];

const VIEW: readonly AppMenuRow[] = [
  row('toggle-sidebar', 'Toggle Sidebar'),
  row('toggle-inspector', 'Toggle Panel'),
  row('toggle-dock', 'Toggle Terminal'),
  row('split-open', 'Open Chat Beside…', true),
  row('split-next', 'Next Pane'),
  row('split-prev', 'Previous Pane'),
  row('split-close', 'Close Pane'),
  row('split-full', 'Full Screen Chats'),
  { label: 'Appearance', separate: true, submenu: APPEARANCE },
  row('zoom-in', 'Bigger Text'),
  row('zoom-out', 'Smaller Text'),
  row('zoom-reset', 'Actual Size'),
];

const GO: readonly AppMenuRow[] = [
  row('go-overview', 'Overview'),
  row('go-tasks', 'Tasks'),
  row('go-issues', 'Issues'),
  row('go-actions', 'Actions'),
  row('go-sentinel', 'Pod'),
  row('go-dashboard', 'Dashboard'),
  row('go-search', 'Search'),
  row('go-usage', 'Usage'),
  row('go-terminal', 'Terminal'),
  row('go-files', 'Shared Files'),
  row('ws-prev', 'Previous Workspace', true),
  row('ws-next', 'Next Workspace'),
  row('inbox', 'Inbox', true),
];

/** The whole menu: Settings and the two ways to find anything, then the menu bar's menus. */
export const APP_MENU: readonly AppMenuRow[] = [
  row('settings', 'Settings…'),
  row('help-keys', 'Keys and Commands'),
  row('palette', 'Find or Do Anything…'),
  { label: 'File', separate: true, submenu: FILE },
  { label: 'View', submenu: VIEW },
  { label: 'Go', submenu: GO },
  row('help-welcome', 'Welcome to Beluga', true),
];

/**
 * Windows' menu button (layout/AppMenu.tsx): the whole menu bar (src-tauri/src/menu.rs) as one menu,
 * in its order. Left out: what does nothing on Windows (Services, Hide Others, Show All, Enter Full
 * Screen, and Window › Beluga, as the window is in front already).
 */
export const WINDOWS_MENU: readonly AppMenuRow[] = [
  {
    label: 'Beluga',
    submenu: [
      { ...row('about', 'About Beluga'), icon: 'info' },
      row('check-updates', 'Check for Updates…'),
      row('settings', 'Settings…', true),
      { ...row('hide', 'Hide Beluga', true), icon: 'hideWindow', keys: 'Cmd+H' },
      { ...row('quit', 'Quit Beluga', true), keys: 'Cmd+Q' },
    ],
  },
  { label: 'File', submenu: [...FILE, { ...row('close-window', 'Close Window', true), keys: 'Cmd+W' }] },
  {
    label: 'Edit',
    submenu: [
      { ...row('edit-undo', 'Undo'), icon: 'undo', keys: 'Cmd+Z' },
      { ...row('edit-redo', 'Redo'), icon: 'redo', keys: 'Cmd+Y' },
      { ...row('edit-cut', 'Cut', true), icon: 'cut', keys: 'Cmd+X' },
      { ...row('edit-copy', 'Copy'), icon: 'copy', keys: 'Cmd+C' },
      { ...row('edit-paste', 'Paste'), icon: 'paste', keys: 'Cmd+V' },
      row('paste-plain', 'Paste as Plain Text'),
      { ...row('edit-select-all', 'Select All'), icon: 'selectAll', keys: 'Cmd+A' },
      row('find', 'Search Conversations', true),
      row('sidebar-search', 'Search in the Sidebar'),
    ],
  },
  {
    label: 'View',
    submenu: [
      row('palette', 'Find or Do Anything…'),
      row('toggle-sidebar', 'Toggle Sidebar', true),
      row('toggle-inspector', 'Toggle Panel'),
      row('panel-scratch', 'Scratch'),
      row('panel-changes', 'Changes'),
      row('panel-files', 'Files'),
      row('panel-info', 'Info'),
      row('panel-terminal', 'Terminal'),
      row('panel-history', 'History'),
      row('panel-background', 'Background'),
      row('panel-phone', 'Phone'),
      row('toggle-dock', 'Toggle Terminal', true),
      ...VIEW.slice(VIEW.findIndex((r) => r.id === 'split-open')),
    ],
  },
  {
    label: 'Conversation',
    submenu: [
      row('conv-stop', 'Stop Claude'),
      row('conv-plan', 'Plan First'),
      row('conv-find', 'Find…', true),
      row('conv-find-next', 'Find Next'),
      row('conv-find-prev', 'Find Previous'),
      row('conv-terminal', 'Show as Terminal', true),
      row('conv-copy', 'Copy Last Answer'),
      row('conv-clear', 'Clear Conversation…'),
    ],
  },
  {
    label: 'Workspace',
    submenu: [
      row('ws-commit', 'Commit…'),
      row('ws-pr', 'Pull Request…'),
      row('ws-merge', 'Merge…'),
      row('ws-run', 'Run', true),
      row('ws-review', 'Ask Claude to Review…'),
      row('ws-finder', 'Show in File Explorer', true),
      row('ws-fork', 'Fork…'),
      row('ws-archive', 'Archive…'),
    ],
  },
  { label: 'Go', submenu: GO },
  {
    label: 'Window',
    submenu: [
      { ...row('minimize', 'Minimize'), icon: 'minus', keys: 'Cmd+M' },
      { ...row('maximize', 'Maximize'), icon: 'square' },
    ],
  },
  { label: 'Help', submenu: [row('help-welcome', 'Welcome to Beluga'), row('help-keys', 'Keys and Commands', true), row('help-log', 'Open the Log'), row('help-no-plugins', 'Reload Without Plugins')] },
];

/** The appearance a row picks, if it's one of View › Appearance's (it shows a check when it's yours). */
export const appearanceOf = (id: string | undefined): Appearance | undefined => {
  const m = /^appearance-(system|light|dark)$/.exec(id ?? '');
  return m ? (m[1] as Appearance) : undefined;
};
