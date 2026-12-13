import { IconButton } from '../../components/ui.js';
import { useApi, useApp } from '../../lib/beluga.js';

/** Line wrap in the panel's file previews (Files, Scratch): this computer's setting, kept by Beluga. */
export const usePanelWrap = (): boolean => useApp((st) => st.prefs.panelWrap);

/** Wrap long lines, or let them scroll sideways, in a file previewed in the panel. */
export function WrapToggle({ wrap }: { wrap: boolean }) {
  const api = useApi();
  return <IconButton size="small" icon="wrap" label={wrap ? 'Don’t wrap long lines' : 'Wrap long lines'} active={wrap} onClick={() => void api.session.setPrefs({ panelWrap: !wrap })} />;
}
