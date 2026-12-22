import { useState } from 'react';
import type { FactoryView } from '@beluga/shared/factory.js';
import { Row, Switch } from '../../dialogs/settings-controls.js';
import { useFactoryCall } from './use-factory-call.js';

/**
 * Slack on a factory (BLG-1540), a switch in its Settings pane: an admin connects the factory to the
 * team's Slack app (the one their own Beluga is connected to; the factory keeps it in its own
 * slack.json). Then the factory listens too, and runs members' mentions when they say so or their
 * computers are off. The switch shows what was asked at once, until the factory answers (BLG-1672).
 */
export function SlackRow({ factory }: { readonly factory: FactoryView }) {
  const call = useFactoryCall();
  const [want, setWant] = useState<boolean>();
  const on = want ?? factory.slack.connected;
  const turn = (next: boolean): void => {
    setWant(next);
    const asked = next
      ? call('factory.slack.connect', [factory.id], `${factory.name} now runs Slack mentions.`)
      : call('factory.slack.disconnect', [factory.id], `${factory.name} no longer runs Slack mentions.`);
    void asked.finally(() => setWant(undefined));
  };
  const detail = factory.slack.connected ? `Runs members’ mentions${factory.slack.team ? ` in ${factory.slack.team}` : ''}.` : 'Run members’ Slack mentions there when they say so, or while their computers are off.';
  return (
    <Row label="Slack" detail={detail}>
      <Switch on={on} label="Slack" onChange={(next) => (want === undefined ? turn(next) : undefined)} />
    </Row>
  );
}
