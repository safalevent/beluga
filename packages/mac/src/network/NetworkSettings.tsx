import { useState } from 'react';
import { Button } from '../components/ui.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { Group, Row, Select, Switch } from '../dialogs/settings-controls.js';
import { openNet } from './net-sheets.js';
import { errorText, quietly, useNetwork } from './use-net.js';
import { upFirst, yourComputer } from '../lib/os-words.js';

/** Settings › People & access: talking with friends directly (the Beluga network), on or off. */
export function NetworkSettings() {
  const { client, ui } = useBeluga();
  const net = useNetwork();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const turn = async (on: boolean): Promise<void> => {
    setBusy(true);
    setError(undefined);
    try {
      await quietly(client, client.api.network.setEnabled(on));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  };
  const friends = net.friends.length;
  const groups = net.groups.filter((g) => g.active).length;
  const chatClaude = useApp((st) => st.prefs.chatClaude);
  const shareUsage = useApp((st) => st.prefs.shareUsage);
  const readReceipts = useApp((st) => st.prefs.readReceipts);
  const findable = useApp((st) => st.prefs.findable);
  const friendSearch = useApp((st) => st.prefs.friendSearch);
  return (
    <Group title="Friends">
      <Row
        label="Talk with friends directly"
        detail={
          error ? (
            <span style={{ color: 'var(--error)' }}>{error}</span>
          ) : busy ? (
            'Turning it on…'
          ) : net.down !== undefined ? (
            `It didn’t start: ${net.down}. Beluga keeps trying.`
          ) : net.enabled ? (
            `${upFirst(yourComputer())} connects straight to your friends’ computers, end-to-end encrypted. ${friends} friend${friends === 1 ? '' : 's'}, ${groups} channel${groups === 1 ? '' : 's'}.`
          ) : (
            'Messages, channels and files go from computer to computer, end-to-end encrypted. No server, no account.'
          )
        }
      >
        <Switch label="Talk with friends directly" on={net.enabled || net.down !== undefined || busy} onChange={(v) => void turn(v)} />
      </Row>
      {net.enabled ? (
        <Row label="Add a friend" detail="Send them a code or a link; they’re your friend once they use it.">
          <Button
            onClick={() => {
              ui.patch({ settings: undefined });
              openNet({ kind: 'add_friend' });
            }}
          >
            Add a Friend…
          </Button>
        </Row>
      ) : null}
      {net.enabled ? (
        <Row label="Who can ask your agent in chats" detail="It uses your own sign-in. People who aren’t your friends need your trust.">
          <Select<'everyone' | 'trusted' | 'off'>
            label="Who can ask your agent in chats"
            value={chatClaude}
            options={[
              { value: 'everyone', label: 'Friends in the chat' },
              { value: 'trusted', label: 'People I trust' },
              { value: 'off', label: 'Only me' },
            ]}
            onChange={(v) => void client.api.session.setPrefs({ chatClaude: v })}
          />
        </Row>
      ) : null}
      {net.enabled ? (
        <Row label="Who sees your usage" detail="How much of your plans is left. Never your chats or code.">
          <Select<'trusted' | 'everyone' | 'off'>
            label="Who sees your usage"
            value={shareUsage}
            options={[
              { value: 'trusted', label: 'People I trust' },
              { value: 'everyone', label: 'All my friends' },
              { value: 'off', label: 'No one' },
            ]}
            onChange={(v) => void client.api.session.setPrefs({ shareUsage: v })}
          />
        </Row>
      ) : null}
      {net.enabled ? (
        <Row label="Say when you’ve seen a message" detail="Off, friends only see Delivered.">
          <Switch label="Say when you’ve seen a message" on={readReceipts} onChange={(v) => void client.api.session.setPrefs({ readReceipts: v })} />
        </Row>
      ) : null}
      {net.enabled ? (
        <Row label="Friends of friends can find you" detail="They can ask to be your friend. They see only your name.">
          <Switch label="Friends of friends can find you" on={findable} onChange={(v) => void client.api.session.setPrefs({ findable: v })} />
        </Row>
      ) : null}
      {net.enabled ? (
        <Row label="Help friends find your friends" detail="By name, one at a time. Never your whole list.">
          <Switch label="Help friends find your friends" on={friendSearch} onChange={(v) => void client.api.session.setPrefs({ friendSearch: v })} />
        </Row>
      ) : null}
    </Group>
  );
}
