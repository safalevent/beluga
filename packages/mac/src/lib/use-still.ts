import { useReducedMotion } from 'motion/react';

/** Whether motion is off: the system's Reduce Motion, or Beluga's own setting (data-motion, styles/tokens.css). */
export const useStill = (): boolean => Boolean(useReducedMotion()) || document.documentElement.dataset.motion === 'reduce';
