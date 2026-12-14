import { Fragment } from 'react';
import { Icon } from '../../components/Icon.js';
import { cx } from '../../components/ui.js';
import type { Crumb } from './files-page-model.js';
import s from './files-page.module.css';

/** Where a folder is: each folder above it a click away, the last one its own name. */
export function Crumbs({ crumbs, onGo }: { crumbs: readonly Crumb[]; onGo: (path: string) => void }) {
  return (
    <nav className={s.crumbs} aria-label="Folder path">
      {crumbs.map((c, i) => {
        const last = i === crumbs.length - 1;
        return (
          <Fragment key={`${i}:${c.path}`}>
            {i ? <Icon name="chevronRight" size={9} className={s.crumbSep} /> : null}
            {last ? (
              <span className={cx(s.crumb, s.crumbLast)} title={c.label} aria-current="page">
                {c.label}
              </span>
            ) : (
              <button type="button" className={s.crumb} title={c.label} onClick={() => onGo(c.path)}>
                {c.label}
              </button>
            )}
          </Fragment>
        );
      })}
    </nav>
  );
}
