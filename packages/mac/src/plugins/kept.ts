import { useEffect, useState } from 'react';
import type { PluginKept } from '@beluga/plugins/model.js';
import { useBeluga } from '../lib/beluga.js';

export const sized = (bytes: number): string => (bytes < 1000 ? `${bytes} bytes` : bytes < 1_000_000 ? `${Math.round(bytes / 1000)} KB` : `${(bytes / 1_000_000).toFixed(1)} MB`);

/** What a plugin keeps, read when a sheet about it opens. */
export function useKept(id: string): PluginKept | undefined {
  const { home } = useBeluga();
  const [kept, setKept] = useState<PluginKept>();
  useEffect(() => {
    let alive = true;
    void home.api.plugins.kept(id).then((k) => alive && setKept(k as PluginKept), () => alive && setKept({ bytes: 0, keys: [] }));
    return () => {
      alive = false;
    };
  }, [home, id]);
  return kept;
}
