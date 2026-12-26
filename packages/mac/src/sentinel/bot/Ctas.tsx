import type { ReactNode } from 'react';
import { Icon, type IconName } from '../../components/Icon.js';
import { cx } from '../../components/ui.js';
import s from './ctas.module.css';

/** What a sentinel wants you to tap, large and side by side: the likely answer in colour, the others solid beside it. `slim`: for the sidebar. */
export const Ctas = ({ children, label, slim }: { children: ReactNode; label?: string; slim?: boolean | undefined }) => (
  <div className={s.ctas} data-slim={slim || undefined} role="group" aria-label={label}>
    {children}
  </div>
);

export function Cta({ main, tone, icon, disabled, onTap, children }: { main?: boolean; tone?: 'merge'; icon?: IconName; disabled?: boolean; onTap: () => void; children: ReactNode }) {
  return (
    <button type="button" className={cx(s.cta, main && s.main)} data-tone={tone} disabled={disabled} onClick={(e) => (e.stopPropagation(), onTap())}>
      {icon ? <Icon name={icon} size={15} /> : null}
      <span>{children}</span>
    </button>
  );
}
