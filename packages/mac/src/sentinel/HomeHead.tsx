import { type KeyboardEvent, type ReactNode, useRef } from 'react';
import { Icon, type IconName } from '../components/Icon.js';
import { Tip } from '../components/ui.js';
import s from './home.module.css';

export type HomeTab = 'dashboards' | 'sentinels' | 'chat';

const TABS: ReadonlyArray<{ readonly value: HomeTab; readonly label: string; readonly icon: IconName; readonly hint: string }> = [
  { value: 'dashboards', label: 'Dashboards', icon: 'gauge', hint: 'What your whales bring back, as numbers, charts, tables and words' },
  { value: 'sentinels', label: 'Whales', icon: 'sentinel', hint: 'Who watches and works for you' },
  { value: 'chat', label: 'Chat', icon: 'chat', hint: 'Talk to all your whales at once' },
];

/** The top of Sentinel's page: its dashboards, its whales and the chat with all of them as tabs, and at the end what you can do on this one. It stays put as you switch and scroll. */
export function HomeHead({ tab, onTab, children }: { tab: HomeTab; onTab: (tab: HomeTab) => void; children?: ReactNode }) {
  const list = useRef<HTMLDivElement>(null);
  // As tabs work everywhere: one stop for Tab, the arrows go between them.
  const onKey = (e: KeyboardEvent): void => {
    const by = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0;
    if (!by) return;
    e.preventDefault();
    const next = (TABS.findIndex((x) => x.value === tab) + by + TABS.length) % TABS.length;
    onTab(TABS[next]!.value);
    list.current?.querySelectorAll<HTMLElement>('[role="tab"]')[next]?.focus();
  };
  return (
    <div className={s.head}>
      <div ref={list} className={s.tabs} role="tablist" aria-label="Show" onKeyDown={onKey}>
        {TABS.map((x) => (
          <Tip key={x.value} label={x.hint}>
            <button type="button" role="tab" className={s.tab} aria-selected={tab === x.value} tabIndex={tab === x.value ? 0 : -1} onClick={() => onTab(x.value)}>
              <Icon name={x.icon} size={15} />
              {x.label}
            </button>
          </Tip>
        ))}
      </div>
      <span className={s.grow} />
      <div className={s.headActions}>{children}</div>
    </div>
  );
}
