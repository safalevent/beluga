import type { RunSummary } from '@beluga/core/sentinel/model.js';
import { Icon } from '../components/Icon.js';
import { Tip } from '../components/ui.js';
import { yourComputer } from '../lib/os-words.js';
import s from './cover-setting.module.css';

/** On a run a factory did while your computer was off: its mark, and the words when you point at it. Nothing for a run of this computer's. */
export function CoveredMark({ run, size = 11 }: { run: Pick<RunSummary, 'on'> | undefined; size?: number }) {
  if (!run?.on) return null;
  const words = `Done on ${run.on.factory} while ${yourComputer()} was off`;
  return (
    <Tip label={words}>
      <span className={s.mark} role="img" aria-label={words}>
        <Icon name="factory" size={size} />
      </span>
    </Tip>
  );
}
