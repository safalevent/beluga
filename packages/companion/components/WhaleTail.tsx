import { createLucideIcon } from 'lucide-react-native';

/** The pod's mark: a whale's tail over the water, as the Mac app draws it (Icon.tsx `sentinel`, there on a 16 grid). */
export const WhaleTail = createLucideIcon('WhaleTail', [
  ['path', { d: 'M12 9.3C10.8 6.5 7.2 4.4 2.4 4.7c.8 4.6 3.6 7.3 7.5 8.1.4 1.8.3 3.4-.5 5.1', key: 'left' }],
  ['path', { d: 'M12 9.3c1.2-2.8 4.8-4.9 9.6-4.6-.8 4.6-3.6 7.3-7.5 8.1-.4 1.8-.3 3.4.5 5.1', key: 'right' }],
  ['path', { d: 'M3.5 20c1.4-1.2 2.8-1.2 4.2 0s2.9 1.2 4.3 0 2.9-1.2 4.3 0 2.8 1.2 4.2 0', key: 'water' }],
]);
