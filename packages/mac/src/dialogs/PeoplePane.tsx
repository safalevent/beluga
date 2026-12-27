import { TRUST_INFO, trustOf } from '@beluga/core/trust.js';
import { TUNNEL_LABELS, TUNNEL_ORDER } from '@beluga/ui/settings-menus.js';
import { Avatar, Button } from '../components/ui.js';
import { AccessSettings } from '../gateway/AccessSettings.js';
import { ChromeAccessSettings } from '../gateway/ChromeAccessSettings.js';
import { useApi, useApp, useBeluga } from '../lib/beluga.js';
import { NetworkSettings } from '../network/NetworkSettings.js';
import { befriend, openFriendCard } from '../network/use-net.js';
import { Group, Row, Select, Switch } from './settings-controls.js';
import s from './settings.module.css';

/** Settings › People & access: friends, what their requests may do here, and who is in the room. */
export function PeoplePane() {
  const api = useApi();
  const { client, ui } = useBeluga();
  const state = useApp((st) => st);
  const others = state.peers.filter((p) => p.peerId !== state.selfId);
  const remembered = Object.entries(state.remembered).filter(([id]) => !others.some((p) => p.peerId === id));
  return (
    <>
      <NetworkSettings />
      <Group title="Requests from people">
        <Row label="Friends' requests for your agent" detail="For people with no trust level yet.">
          <Select
            label="Default policy"
            value={state.policy}
            onChange={(v) => void api.session.setClaudeSharing(v)}
            options={[
              { value: 'ask', label: 'Ask me each time' },
              { value: 'auto', label: 'Allow everyone' },
              { value: 'deny', label: 'Keep it private' },
            ]}
          />
        </Row>
        <Row label="Friends may start work here" detail="You approve each request.">
          <Switch label="Friend worktrees" on={state.prefs.friendWorktrees === 'ask'} onChange={(v) => void api.session.setFriendWorktrees(v ? 'ask' : 'off')} />
        </Row>
        <Row label="When a request wants to edit outside your shared folders" detail="Secrets stay blocked either way.">
          <Select
            label="Edits outside shared folders"
            value={state.prefs.outsideEdits}
            onChange={(v) => void api.session.setPrefs({ outsideEdits: v })}
            options={[
              { value: 'ask', label: 'Ask me', description: 'Allow once, Always for that folder, or Deny' },
              { value: 'never', label: 'Never', description: 'Refused: share the folder to allow edits there' },
            ]}
          />
        </Row>
      </Group>
      <AccessSettings />
      {/* Trust is shown here and set on each friend's card (BLG-202). */}
      <Group title="In the room">
        {others.length ? (
          others.map((p) => {
            const friend = state.network.friends.some((f) => f.peerId === p.peerId);
            return (
              <Row key={p.peerId} label={p.name} detail={`${TRUST_INFO[trustOf(state, p.peerId)].label}. ${friend ? 'Change it on their card.' : 'Add them as a friend to set it.'}`}>
                <Avatar name={p.name} id={p.peerId} size={20} />
                {friend ? (
                  <Button
                    variant="quiet"
                    onClick={() => {
                      ui.patch({ settings: undefined });
                      openFriendCard(client, p.peerId);
                    }}
                  >
                    Their Card…
                  </Button>
                ) : p.guest || state.guests[p.peerId] ? null : (
                  <Button variant="quiet" onClick={() => void befriend(client, p.peerId, p.name)}>
                    Add as Friend
                  </Button>
                )}
              </Row>
            );
          })
        ) : (
          <div className={s.note}>Nobody else is here yet.</div>
        )}
      </Group>
      {remembered.length ? (
        <Group title="Remembered from before">
          {remembered.map(([id, r]) => (
            <Row key={id} label={r.name} detail={TRUST_INFO[r.trust].label}>
              <Button variant="quiet" onClick={() => void api.people.forget(id)}>
                Forget
              </Button>
            </Row>
          ))}
        </Group>
      ) : null}
      <Group title="Remote access">
        <Row label="How friends reach you" detail="Takes effect for the next invite.">
          <Select label="Tunnel" value={state.prefs.tunnel} onChange={(v) => void api.session.setPrefs({ tunnel: v })} options={TUNNEL_ORDER.map((t) => ({ value: t, label: TUNNEL_LABELS[t] }))} />
        </Row>
        {state.isHost ? (
          <Row label="Take new people" detail={state.roomOpen ? 'Anyone with the link can come in (or knock).' : 'Closed: nobody new can join, even with the link.'}>
            <Switch label="Room open" on={state.roomOpen} onChange={(v) => void api.session.setRoomOpen(v)} />
          </Row>
        ) : null}
        <Row label="Invite link">
          <Button onClick={() => void api.session.copyInvite()}>Copy</Button>
          {state.isHost ? (
            <Button variant="quiet" onClick={() => void api.session.newInviteLink()}>
              New link
            </Button>
          ) : null}
        </Row>
      </Group>
      <ChromeAccessSettings />
    </>
  );
}
