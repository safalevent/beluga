import * as Dialog from '@radix-ui/react-dialog';
import { type ReactNode, useLayoutEffect, useMemo, useRef } from 'react';
import { Icon } from '../components/Icon.js';
import { Segmented, cx } from '../components/ui.js';
import { DeviceLockSettings, useDeviceLockOffered } from '../factory/device/DeviceLock.js';
import { type SettingsPane, useBeluga, useUi } from '../lib/beluga.js';
import { webServed } from '../lib/boot.js';
import { PhoneSettings } from '../phone/Phone.js';
import { AboutPane } from './AboutPane.js';
import { AccountSettings } from './AccountSettings.js';
import { AdvancedPane, LimitsPane } from './AdvancedPane.js';
import { AgentAccountsPane, AgentPane } from './AgentPane.js';
import { AppearancePane } from './AppearancePane.js';
import { EnvironmentSettings } from './EnvironmentSettings.js';
import { ExperimentalSettings } from './ExperimentalSettings.js';
import { ExternalAgentsSettings } from './ExternalAgentsSettings.js';
import { FireSettings } from './FireSettings.js';
import { GeneralPane } from './GeneralPane.js';
import { KeyboardSettings } from './KeyboardSettings.js';
import { LayoutPane } from './LayoutPane.js';
import { MachinesSettings } from './MachinesSettings.js';
import { MenuBarSettings } from './MenuBarSettings.js';
import { NotificationSettings } from './NotificationSettings.js';
import { OutsideSettings } from './OutsideSettings.js';
import { PeoplePane } from './PeoplePane.js';
import { PluginsSettings } from './PluginsSettings.js';
import { PromptsGroup } from './PromptsSettings.js';
import { SettingsSearchField, SettingsSearchResults, useSettingsSearch } from './SettingsSearch.js';
import { SlackSettings } from './SlackSettings.js';
import { StartersSettings } from './StartersSettings.js';
import { TerminalSettings } from './TerminalSettings.js';
import { TracesSettings } from './TracesSettings.js';
import { VoiceSettings } from './VoiceSettings.js';
import { WorkspacesPane } from './WorkspacesPane.js';
import { PAGE_GROUPS, PANES, pageOf, tabLabel } from './settings-index.js';
import s from './settings.module.css';

/** Settings › Agent › Prompts: yours for new chats, then the ones Beluga sends. */
function PromptsPane() {
  return (
    <>
      <div className={s.block}>
        <h3 className={s.groupTitle}>Starter prompts</h3>
        <StartersSettings />
      </div>
      <PromptsGroup />
    </>
  );
}

const BODY: Record<SettingsPane, () => ReactNode> = {
  general: GeneralPane,
  account: AccountSettings,
  appearance: AppearancePane,
  layout: LayoutPane,
  menubar: MenuBarSettings,
  fire: FireSettings,
  notifications: NotificationSettings,
  voice: VoiceSettings,
  keyboard: KeyboardSettings,
  claude: AgentPane,
  agents: AgentAccountsPane,
  starters: PromptsPane,
  workspaces: WorkspacesPane,
  environment: EnvironmentSettings,
  terminal: TerminalSettings,
  people: PeoplePane,
  computers: MachinesSettings,
  phone: PhoneSettings,
  factory: DeviceLockSettings,
  slack: SlackSettings,
  outside: OutsideSettings,
  external: ExternalAgentsSettings,
  traces: TracesSettings,
  plugins: PluginsSettings,
  advanced: AdvancedPane,
  limits: LimitsPane,
  experimental: ExperimentalSettings,
  about: AboutPane,
};

/** The app's own panes a browser has no use for (it has no menu bar icon). */
const APP_ONLY: ReadonlySet<SettingsPane> = new Set(['menubar']);

/** Beluga's settings: pages on the left (settings-index.ts), a page's sections as tabs in its header. */
export function Settings() {
  const pane = useUi((u) => u.settings);
  return pane ? <SettingsWindow pane={pane} /> : null;
}

/**
 * The window, with the search above the panes (BLG-740): opened, the field has focus; ⌘F comes
 * back to it, Esc clears it, and a second Esc closes the window.
 */
function SettingsWindow({ pane }: { pane: SettingsPane }) {
  const { ui } = useBeluga();
  // Factory › Device Lock (BLG-1585): only in the app on a factory's own computer.
  const deviceLock = useDeviceLockOffered();
  const page = pageOf(pane);
  const panes = useMemo(() => PANES.filter((p) => !(webServed() && APP_ONLY.has(p.id)) && (p.id !== 'factory' || deviceLock)), [deviceLock]);
  const scroll = useRef<HTMLDivElement>(null);
  const search = useSettingsSearch(panes, pane, (id) => ui.patch({ settings: id }), scroll);
  const shown = (id: SettingsPane): boolean => panes.some((p) => p.id === id);
  const tabs = page.sections.filter(shown);
  const go = (id: SettingsPane): void => {
    ui.patch({ settings: id });
    search.browse();
  };
  // Another section starts at its top (a row the search opens scrolls into view after).
  useLayoutEffect(() => {
    if (scroll.current) scroll.current.scrollTop = 0;
  }, [pane]);
  const Body = BODY[pane];
  // Opened from the welcome (Set Up… on Your agents): over it, not hidden behind it.
  const overWelcome = document.querySelector('[data-welcome]') ? '' : undefined;
  return (
    <Dialog.Root open onOpenChange={(v) => (v ? undefined : ui.patch({ settings: undefined }))}>
      <Dialog.Portal>
        <Dialog.Overlay className={s.overlay} data-over-welcome={overWelcome} />
        <Dialog.Content
          className={s.window}
          data-settings-window=""
          data-over-welcome={overWelcome}
          aria-describedby={undefined}
          onOpenAutoFocus={(e) => {
            e.preventDefault();
            search.field.current?.focus();
          }}
          onEscapeKeyDown={(e) => {
            if (!search.query) return;
            e.preventDefault();
            search.clear();
          }}
        >
          <nav className={s.nav}>
            <Dialog.Title className={s.title}>Settings</Dialog.Title>
            <SettingsSearchField search={search} />
            {PAGE_GROUPS.map((group, i) => {
              const pages = group.pages.filter((p) => p.sections.some(shown));
              return pages.length ? (
                <div key={group.title ?? i} role="group" className={s.navGroup} {...(group.title ? { 'aria-label': group.title } : {})}>
                  {group.title ? (
                    <div className={s.navTitle} aria-hidden="true">
                      {group.title}
                    </div>
                  ) : null}
                  {pages.map((p) => (
                    <button
                      key={p.label}
                      type="button"
                      className={cx(s.navItem, p === page && !search.showing && s.navOn, search.showing && !p.sections.some((id) => search.matched.has(id)) && s.navDim)}
                      onClick={() => go(p === page ? pane : p.sections.find(shown)!)}
                    >
                      <Icon name={p.icon} size={15} />
                      {p.label}
                    </button>
                  ))}
                </div>
              ) : null;
            })}
          </nav>
          <div className={s.body}>
            <div className={s.bodyHead}>
              <h2 className={s.paneTitle}>{search.showing ? 'Search' : page.label}</h2>
              {!search.showing && tabs.length > 1 ? (
                <div className={s.tabs}>
                  <Segmented<SettingsPane> label={page.label} value={pane} onChange={go} options={tabs.map((id) => ({ value: id, label: tabLabel(id) }))} />
                </div>
              ) : null}
              <Dialog.Close className={s.close} aria-label="Close">
                <Icon name="x" size={14} />
              </Dialog.Close>
            </div>
            <div ref={scroll} className={s.scroll}>
              <div className={s.content}>{search.showing ? <SettingsSearchResults search={search} panes={panes} /> : <Body />}</div>
            </div>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
