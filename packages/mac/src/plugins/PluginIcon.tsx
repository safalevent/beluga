import type { CSSProperties } from 'react';
import type { PluginView } from '@beluga/plugins/model.js';
import { Icon, type IconName, isIconName } from '../components/Icon.js';
import s from './plugins.module.css';

/** A place's icon: one of Beluga's by name, or the plugin's own SVG in the colour of the words around it. */
export function PlaceIcon({ plugin, icon, size }: { plugin: PluginView; icon: string; size: number }) {
  const own = plugin.icons?.[icon];
  if (own) return <span className={s.ownIcon} style={{ width: size, height: size, '--plugin-icon': `url("${own}")` } as CSSProperties} aria-hidden="true" />;
  return <Icon name={isIconName(icon) ? icon : ('grid' satisfies IconName)} size={size} />;
}

/** The plugin itself, in Settings and the consent sheet. */
export function PluginMark({ plugin, size = 28 }: { plugin: Pick<PluginView, 'icon'>; size?: number }) {
  return plugin.icon ? <img className={s.mark} src={plugin.icon} width={size} height={size} alt="" /> : <span className={s.markEmpty} style={{ width: size, height: size }}><Icon name="epic" size={Math.round(size * 0.6)} /></span>;
}
