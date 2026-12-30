import type { CSSProperties } from 'react';
import type { SyncProvider } from '@beluga/core/board/model.js';
import s from './TrackerLogo.module.css';

/**
 * Each tracker's own mark, as Simple Icons (CC0) draws it, in its brand colour: Linear's
 * #5E6AD2, Jira's #0052CC (lighter in dark mode, where that blue wouldn't show). Simple Icons has none
 * for YouTrack, so it's a plain tile with its letters, not JetBrains' own mark.
 */
const LOGOS: Readonly<Record<SyncProvider, { readonly d: string; readonly fill: string; readonly dark?: string }>> = {
  linear: {
    d: 'M2.886 4.18A11.982 11.982 0 0 1 11.99 0C18.624 0 24 5.376 24 12.009c0 3.64-1.62 6.903-4.18 9.105L2.887 4.18ZM1.817 5.626l16.556 16.556c-.524.33-1.075.62-1.65.866L.951 7.277c.247-.575.537-1.126.866-1.65ZM.322 9.163l14.515 14.515c-.71.172-1.443.282-2.195.322L0 11.358a12 12 0 0 1 .322-2.195Zm-.17 4.862 9.823 9.824a12.02 12.02 0 0 1-9.824-9.824Z',
    fill: '#5E6AD2',
    dark: '#8B93E6',
  },
  jira: {
    d: 'M11.571 11.513H0a5.218 5.218 0 0 0 5.232 5.215h2.13v2.057A5.215 5.215 0 0 0 12.575 24V12.518a1.005 1.005 0 0 0-1.005-1.005zm5.723-5.756H5.736a5.215 5.215 0 0 0 5.215 5.214h2.129v2.058a5.218 5.218 0 0 0 5.215 5.214V6.758a1.001 1.001 0 0 0-1.001-1.001zM23.013 0H11.455a5.215 5.215 0 0 0 5.215 5.215h2.129v2.057A5.215 5.215 0 0 0 24 12.483V1.005A1.001 1.001 0 0 0 23.013 0Z',
    fill: '#0052CC',
    dark: '#4C9AFF',
  },
  youtrack: {
    // A rounded tile; the letters Y and T are cut out of it.
    d: 'M5 1h14a4 4 0 0 1 4 4v14a4 4 0 0 1-4 4H5a4 4 0 0 1-4-4V5a4 4 0 0 1 4-4ZM4 7l3 5.4V17h2v-4.6L12 7H9.8L8 10.4 6.2 7ZM12.6 7v1.9h2.7V17h2V8.9h2.7V7Z',
    fill: '#B0408F',
    dark: '#D987BF',
  },
};

/** A tracker's mark (Linear, Jira, YouTrack), beside its name: decoration, so screen readers skip it. */
export function TrackerLogo({ provider, size = 14 }: { readonly provider: SyncProvider; readonly size?: number }) {
  const logo = LOGOS[provider];
  return (
    <svg className={s.logo} viewBox="0 0 24 24" width={size} height={size} aria-hidden="true" style={{ '--fill': logo.fill, ...(logo.dark ? { '--fill-dark': logo.dark } : {}) } as CSSProperties}>
      <path d={logo.d} fillRule="evenodd" />
    </svg>
  );
}
