import { useState } from 'react';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { whalesIn } from '@beluga/core/slack/model.js';
import type { WhaleInSlack } from '@beluga/core/slack/whales/model.js';
import { Icon } from '../../components/Icon.js';
import { SlackMark } from '../../components/SlackMark.js';
import { Button } from '../../components/ui.js';
import { useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { openSettings } from '../../lib/native-routes.js';
import { CreatureFace } from '../../sentinel/bot/Creature.js';
import { Sheet } from './parts.js';
import s from './whales-to-slack.module.css';

const NOW: Readonly<Record<WhaleInSlack['state'], string>> = { adding: 'Joining…', approval: 'Waiting for your Slack admin', on: 'In Slack', leaving: 'Leaving…', unsure: 'Needs a look in its About', left: 'Needs a look in its About' };

/** Add Whales to Slack…: tick the ones that get a Slack user of their own. One after the other; closing this doesn't stop them. */
export function WhalesToSlackSheet({ close }: { readonly close: () => void }) {
  const api = useApi();
  const { ui } = useBeluga();
  const items = useApp((st) => st.sentinel.items);
  const whales = useApp((st) => whalesIn(st.slack));
  const team = useApp((st) => st.slack.team?.name);
  const [picked, setPicked] = useState<readonly string[]>([]);
  const [busy, setBusy] = useState(false);
  const [why, setWhy] = useState<Readonly<Record<string, string>>>({});
  const can = items.filter((x) => !x.friend && !x.from && !x.askedBy);
  const chosen = picked.filter((id) => !whales.each[id]);
  const add = async (): Promise<void> => {
    setBusy(true);
    setWhy({});
    await Promise.all(
      chosen.map(async (id) => {
        const r = await api.slack.addWhale(id).catch((e: unknown) => ({ ok: false as const, error: e instanceof Error ? e.message : String(e) }));
        if (!r.ok) setWhy((w) => ({ ...w, [id]: r.error }));
      }),
    );
    setPicked([]);
    setBusy(false);
  };
  const toSettings = (): void => {
    close();
    openSettings(ui, 'slack');
  };
  return (
    <Sheet
      title="Add Whales to Slack"
      subtitle={`Each gets its own name and face${team ? ` in ${team}` : ''}`}
      badge={<SlackMark size={26} />}
      close={close}
      footer={
        <>
          <span />
          <Button onClick={close}>{busy || !whales.ready ? 'Close' : 'Done'}</Button>
          {whales.ready ? (
            <Button variant="primary" disabled={busy || !chosen.length} onClick={() => void add()}>
              {busy ? 'Adding…' : chosen.length > 1 ? `Add ${chosen.length} Whales` : 'Add Whale'}
            </Button>
          ) : (
            <Button variant="primary" onClick={toSettings}>
              Set Up…
            </Button>
          )}
        </>
      }
    >
      {whales.ready ? null : <p className={s.first}>{whales.by ? `${whales.by} has the key that makes Slack users for whales on your team.` : 'First set this up in Settings, once for your workspace.'}</p>}
      <ul className={s.list}>
        {can.map((x) => {
          const there = whales.each[x.id];
          const bot = botOf(x);
          const says = why[x.id] ?? (there ? NOW[there.state] : undefined);
          return (
            <li key={x.id}>
              <label className={s.whale} data-off={!whales.ready || undefined}>
                <CreatureFace bot={bot} size={30} />
                <span className={s.words}>
                  <strong>{bot.name}</strong>
                  <span data-trouble={why[x.id] ? '' : undefined}>{says ?? x.name}</span>
                </span>
                {there?.state === 'on' ? <Icon name="check" size={14} /> : there ? null : <input type="checkbox" aria-label={bot.name} disabled={busy || !whales.ready} checked={picked.includes(x.id)} onChange={(e) => setPicked(e.target.checked ? [...picked, x.id] : picked.filter((id) => id !== x.id))} />}
              </label>
            </li>
          );
        })}
      </ul>
    </Sheet>
  );
}
