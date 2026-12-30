import type { ButtonHTMLAttributes, ReactNode, Ref } from 'react';
import { cx } from '../../components/ui.js';
import s from './elsewhere.module.css';

/** One app: its mark, how I am there, and what you can do about it. `under`: what belongs to this app only. */
export function AppRow({ mark, name, says, trouble, children, under }: { readonly mark: ReactNode; readonly name: string; readonly says: ReactNode; readonly trouble?: boolean; readonly children?: ReactNode; readonly under?: ReactNode }) {
  return (
    <div className={s.app} role="group" aria-label={name}>
      <span className={s.mark}>{mark}</span>
      <div className={s.words}>
        <strong>{name}</strong>
        <span role="status" data-trouble={trouble || undefined}>{says}</span>
      </div>
      <div className={s.control}>{children}</div>
      {under ? <div className={s.under}>{under}</div> : null}
    </div>
  );
}

/** A soft pill, as its personality has them: what you can tap here that isn't a switch. */
export function Pill({ className, ref, ...rest }: ButtonHTMLAttributes<HTMLButtonElement> & { readonly ref?: Ref<HTMLButtonElement> }) {
  return <button type="button" ref={ref} className={cx(s.pill, className)} {...rest} />;
}
