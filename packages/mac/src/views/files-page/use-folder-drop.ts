import { type RefObject, useEffect, useRef, useState } from 'react';
import { appDropScale } from '../../chat/drop-model.js';
import { inApp } from '../../lib/boot.js';

/**
 * Files dragged from Finder onto a folder's list (BLG-1313): whether one is over it now, and its
 * paths once dropped there. Only in the app (a page has no paths).
 */
export function useFolderDrop(box: RefObject<HTMLElement | null>, onDrop: ((paths: readonly string[]) => void) | undefined): boolean {
  const [over, setOver] = useState(false);
  const latest = useRef(onDrop);
  latest.current = onDrop;
  const enabled = Boolean(onDrop);
  useEffect(() => {
    if (!inApp() || !enabled) return;
    let off: (() => void) | undefined;
    let alive = true;
    const inside = (x: number, y: number): boolean => {
      const r = box.current?.getBoundingClientRect();
      const scale = appDropScale() || 1;
      return Boolean(r && x / scale >= r.left && x / scale <= r.right && y / scale >= r.top && y / scale <= r.bottom);
    };
    void import('../../lib/file-drop.js').then(async ({ onFileDrop }) => {
      const un = await onFileDrop((e) => {
        if (e.type === 'leave') return setOver(false);
        const here = inside(e.position.x, e.position.y);
        if (e.type === 'drop') {
          setOver(false);
          if (here && e.paths.length) latest.current?.(e.paths);
        } else setOver(here);
      });
      if (alive) off = un;
      else un();
    });
    return () => {
      alive = false;
      off?.();
      setOver(false);
    };
  }, [enabled, box]);
  return over;
}
