import { EXPERIMENTS, EXPERIMENT_INFO, type Experiment, experimentOn, withExperiment } from '@beluga/shared/experiments.js';
import { useApi, useApp } from '../lib/beluga.js';
import { Group, More, Row, Switch } from './settings-controls.js';
import x from './experimental.module.css';

/**
 * Settings › Advanced › Experimental: early features, each off until you turn it on (or on until you turn it
 * off: shared/experiments.ts DEFAULT_ON), each saying what it
 * changes in Beluga and what it costs this computer (shared/experiments.ts). Turning one on is
 * saved with your settings, and the daemon follows it at once (what your agent is told, what it
 * may build).
 */
export function ExperimentalSettings() {
  const api = useApi();
  const enabled = useApp((st) => st.prefs.experiments);
  const set = (id: Experiment, on: boolean): void => void api.session.setPrefs({ experiments: withExperiment(enabled, id, on) });
  return (
    <>
      <p className={x.intro}>Early features that may still change. Something not right? Use Report a Problem, in About.</p>
      {EXPERIMENTS.map((id) => {
        const info = EXPERIMENT_INFO[id];
        const on = experimentOn(enabled, id);
        return (
          <Group key={id}>
            <Row label={info.title} detail={info.summary}>
              <Switch label={info.title} on={on} onChange={(v) => set(id, v)} />
            </Row>
            <More label="What changes">
              <div className={x.about}>
                <ul className={x.changes}>
                  {info.changes.map((c) => (
                    <li key={c}>{c}</li>
                  ))}
                </ul>
                <p className={x.cost}>{info.cost}</p>
              </div>
            </More>
          </Group>
        );
      })}
    </>
  );
}
