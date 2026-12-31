import { type ButtonHTMLAttributes, forwardRef, useLayoutEffect, useRef, useState } from 'react';
import { ActionsDropdown } from '../components/SpecMenu.js';
import { Badge, Button, Dot, IconButton, Segmented } from '../components/ui.js';
import { type ShownToolbar, type ToolbarButton, defined, iconOf, tabsWidth } from './toolbar.js';
import s from './plugins.module.css';

/** The toolbar's other parts beside the tabs: the project and the arrows, the page's buttons, search and the bell. */
const REST_W = 500;

/** The tabs a plugin's page put in the toolbar. Their words go when the window is narrow. */
export function PluginTabs({ toolbar, title }: { toolbar: ShownToolbar; title: string }) {
  const at = useRef<HTMLDivElement>(null);
  const [room, setRoom] = useState(Number.POSITIVE_INFINITY);
  useLayoutEffect(() => {
    const bar = at.current?.closest('header');
    if (!bar) return;
    const look = (): void => setRoom(bar.clientWidth - REST_W);
    look();
    const seen = new ResizeObserver(look);
    seen.observe(bar);
    return () => seen.disconnect();
  }, []);
  return (
    <div ref={at} className={s.tabs}>
      <Segmented size="large" label={title} value={toolbar.tab} iconOnly={tabsWidth(toolbar.tabs) > room} onChange={toolbar.pick} options={toolbar.tabs.map((t) => ({ value: t.id, label: t.label, ...(t.hint ? { hint: t.hint } : {}), ...iconOf(t.icon), ...(t.count ? { count: t.count } : {}) }))} />
    </div>
  );
}

/** Its buttons and menus, at the toolbar's right. */
export function PluginButtons({ toolbar }: { toolbar: ShownToolbar }) {
  return toolbar.buttons.map((b) =>
    b.items ? (
      <ActionsDropdown key={b.id} items={b.items.map(({ id, icon, label, ...rest }) => ({ label, ...iconOf(icon), ...defined(rest), onSelect: () => toolbar.pick(id) }))}>
        <ToolButton button={b} />
      </ActionsDropdown>
    ) : (
      <ToolButton key={b.id} button={b} onClick={() => toolbar.pick(b.id)} />
    ),
  );
}

/** A menu's trigger too: what its menu gives it (a ref, its handlers) goes on. */
const ToolButton = forwardRef<HTMLButtonElement, ButtonHTMLAttributes<HTMLButtonElement> & { readonly button: ToolbarButton }>(function ToolButton({ button: b, ...rest }, ref) {
  const icon = iconOf(b.icon);
  if (icon && !b.words && !b.primary) return <IconButton size="large" {...icon} label={b.hint ?? b.label} disabled={b.disabled ?? false} {...(b.active === undefined ? {} : { active: b.active })} {...rest} ref={ref} />;
  return (
    <Button variant={b.primary ? 'primary' : 'quiet'} size="large" className={b.active ? s.toolOn : undefined} {...(b.live ? {} : icon)} title={b.hint} aria-pressed={b.active} disabled={b.disabled ?? false} {...rest} ref={ref}>
      <span className={s.tool}>
        {b.live ? <Dot tone="claude" live /> : null}
        {b.label}
        {b.count ? <Badge count={b.count} urgent /> : null}
      </span>
    </Button>
  );
});
