import { FactoryAwayStrip } from '../item/AwayStrip.js';
import { useState } from 'react';
import { type FactoryView, type JoinRequest, type Member, lockLine, mayChangeRole } from '@beluga/shared/factory.js';
import { Alert } from '../../components/Alert.js';
import { Icon } from '../../components/Icon.js';
import { ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { Button, IconButton } from '../../components/ui.js';
import { Group, Row, Switch } from '../../dialogs/settings-controls.js';
import { useBeluga } from '../../lib/beluga.js';
import { thisComputer, upFirst } from '../../lib/os-words.js';
import { useClock } from '../../lib/window-active.js';
import { PresenceDot } from '../../network/Avatars.js';
import { useFactories } from '../join/factories.js';
import { factoryLine, roleWord } from '../join/factory-words.js';
import { FactorySheets, type FactorySheet } from '../page/FactorySheets.js';
import { HealthGroup, ModelsGroup, NewChatOn, WorkGroup } from '../page/FactoryWork.js';
import { FilesGroup } from '../page/files.js';
import { DesktopGroup } from '../page/desktop.js';
import { InviteSheet } from '../page/InviteSheet.js';
import { FactoryAccounts } from '../page/accounts.js';
import { runnerLine } from '../page/own-sign-out.js';
import { longAgo } from '../page/page-model.js';
import { SlackRow } from '../page/slack.js';
import { FactorySaidLine } from '../page/said.js';
import { useFactoryCall, useYouIn } from '../page/use-factory-call.js';
import { showFactoryWork } from '../sidebar/show-work.js';
import { setFactoryPane } from './open-settings.js';
import { runnerPorts } from '@beluga/shared/factory-models.js';
import { factoryModelsRow, useModelsHere } from '../../machines/models-here.js';
import s from '../../dialogs/settings.module.css';
import c from '../../machines/machines.module.css';

/**
 * Settings › Your Computers › a factory (BLG-1588): its own page, built with Settings' rows and
 * groups. New Chat on it is the one main action (BLG-1639); then Work (how much is there, what runs now),
 * People (presence, role as a value, Invite People… for admins, join requests,
 * Make Admin or Member and Remove… behind •••), My Sign-Ins There, and for admins its own sign-ins
 * and models, how much runs at once, Upkeep, Set Up, Slack, the mailbox and the lock's line.
 * The longer controls open the sheets they always had.
 */
export function FactorySettings({ id }: { readonly id: string }) {
  const factory = useFactories().find((f) => f.id === id);
  return (
    <>
      <div className={c.head}>
        <Button variant="quiet" icon="back" onClick={() => setFactoryPane(undefined)}>
          Your Computers
        </Button>
      </div>
      {factory ? <Pane factory={factory} /> : <div className={s.note}>You aren’t in this factory any more.</div>}
    </>
  );
}

const day = (ms: number): string => new Date(ms).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });

function Pane({ factory }: { readonly factory: FactoryView }) {
  const call = useFactoryCall();
  const { ui } = useBeluga();
  const you = useYouIn(factory);
  const admin = factory.you.role === 'admin';
  const [inviting, setInviting] = useState(false);
  const [sheet, setSheet] = useState<FactorySheet>();
  const toConnect = factory.modelServers?.some((x) => x.lucebox && !x.hasKey) ?? false;
  const [leaving, setLeaving] = useState(false);
  const lock = lockLine(factory.lock, day);
  const leave = (): void => {
    setLeaving(false);
    setFactoryPane(undefined);
    void call('factory.leave', [factory.id], `You left ${factory.name}.`);
  };
  const showInSidebar = (): void => {
    setFactoryPane(undefined);
    showFactoryWork(ui, factory.id);
  };
  const more: ActionItem[] = [
    { label: 'Show in Sidebar', icon: 'rows', onSelect: showInSidebar },
    ...(admin ? [{ label: 'Rename…', icon: 'pencil' as const, onSelect: () => setSheet('rename') }, { label: `Update Beluga on ${factory.name}…`, icon: 'download' as const, onSelect: () => setSheet('update') }] : []),
    { label: `Leave ${factory.name}…`, icon: 'x', danger: true, separate: true, onSelect: () => setLeaving(true) },
  ];
  return (
    <div data-factory-settings={factory.id}>
      <div style={{ position: 'sticky', top: 0, zIndex: 1 }}>
        <FactorySaidLine factory={factory.id} />
      </div>
      <Group>
        <div className={c.head}>
          <span className={c.mark}>
            <Icon name="factory" size={18} />
          </span>
          <div className={c.headText}>
            <div>
              <b>{factory.name}</b> · {roleWord(factory.you.role)}
            </div>
            <div>{factoryLine(factory)}</div>
          </div>
          <NewChatOn factory={factory} />
          <ActionsDropdown items={more}>
            <IconButton icon="more" label={`More for ${factory.name}`} />
          </ActionsDropdown>
        </div>
        {!factory.online && factory.away ? (
          <div style={{ padding: '8px 14px 0' }}>
            <FactoryAwayStrip factory={factory} />
          </div>
        ) : null}
        {admin && !factory.online && !factory.away?.startsWith('tailscale_') ? (
          <Row label={`${factory.name} Isn’t Answering`} detail="If it stays offline while the computer is on, start Beluga there again.">
            <Button icon="terminal" onClick={() => setSheet('repair')}>
              Repair Over SSH…
            </Button>
          </Row>
        ) : null}
        {lock ? <Row label="Device Lock" detail={factory.lock?.problem ? `${lock} ${factory.lock.problem}` : lock} /> : null}
      </Group>

      {admin && factory.requests.length ? (
        <Group title="Asking to Join">
          {factory.requests.map((r) => (
            <RequestRow key={r.peerId} factory={factory} request={r} />
          ))}
        </Group>
      ) : null}

      <WorkGroup factory={factory} showInSidebar={showInSidebar} />

      <Group title="People">
        {admin ? (
          <Row label="Invite People" detail={`Anyone you invite works on ${factory.name} with you.`}>
            <Button icon="plus" onClick={() => setInviting(true)}>
              Invite People…
            </Button>
          </Row>
        ) : null}
        {factory.members.map((m) => (
          <MemberRow key={m.peerId} factory={factory} member={m} you={you} />
        ))}
      </Group>

      <HealthGroup factory={factory} />

      {admin ? null : <ModelsGroup factory={factory} />}

      <FilesGroup factory={factory} />

      <DesktopGroup factory={factory} />

      <Group title="Accounts">
        <div style={{ padding: '10px 14px' }}>
          <div className={s.rowDetail} style={{ marginBottom: 8 }}>
            Work there runs with your own sign-in or the factory’s own. {admin ? 'You sign the factory’s own in and out here.' : 'Its admins sign the factory’s own in and out.'}
          </div>
          <FactoryAccounts factory={factory} />
        </div>
      </Group>

      {admin ? (
        <Group title={`${factory.name}’s Own Models`}>
          {factory.runners.filter((r) => r.kind !== 'subscription').length ? (
            factory.runners
              .filter((r) => r.kind !== 'subscription')
              .map((r) => (
                <Row key={r.id} label={r.label} detail={runnerLine(r)}>
                  <IconButton icon="x" label={`Remove ${r.label}`} onClick={() => void call('factory.runners.remove', [factory.id, r.id], `Removed ${r.label}.`)} />
                </Row>
              ))
          ) : (
            <Row label="None Yet" detail="Work there runs with an account above." />
          )}
          {toConnect ? (
            <Row label="Connect Its Lucebox" detail={`${factory.name} runs on a Lucebox. With its API key, work goes through Lucebox’s own entrance.`}>
              <Button onClick={() => setSheet('runners')}>Connect…</Button>
            </Row>
          ) : null}
          <Row label="Add a Local Model" detail="What anyone’s work there can run with besides an account.">
            <Button onClick={() => setSheet('runners')}>Add…</Button>
          </Row>
        </Group>
      ) : null}

      {admin ? (
        <Group title="How It Runs">
          <Row label="How Much Runs at Once" detail={`${factory.limits.running} at once, ${factory.limits.perMember} for each person. More waits in the queue.`}>
            <Button onClick={() => setSheet('limits')}>Change…</Button>
          </Row>
          <Row label="Upkeep" detail={factory.health?.line ?? 'Cleaning up finished work, backups, free disk and updates.'}>
            <Button onClick={() => setSheet('upkeep')}>Change…</Button>
          </Row>
          <Row label="Set Up" detail="Projects, tools and what each project needs there.">
            <Button onClick={() => setSheet('setup')}>Set Up…</Button>
          </Row>
          <SlackRow factory={factory} />
        </Group>
      ) : (
        <Group title="How It Runs">
          <Row label="Set Up" detail="Projects, tools and what each project needs there.">
            <Button onClick={() => setSheet('setup')}>Set Up…</Button>
          </Row>
        </Group>
      )}

      <ModelsHereGroup factory={factory} />

      <Group title="Mailbox">
        <Row label="Mailbox for Outside Friends" detail={factory.drop?.on ? (factory.drop.mine ? 'Your messages wait there while you’re offline.' : 'Off for you.') : `${factory.name}’s admins haven’t turned this on.`}>
          <Button onClick={() => setSheet('mailbox')}>Change…</Button>
        </Row>
      </Group>

      {inviting ? <InviteSheet factory={factory} close={() => setInviting(false)} /> : null}
      {sheet ? <FactorySheets factory={factory} sheet={sheet} close={() => setSheet(undefined)} /> : null}
      {leaving ? (
        <Alert
          title={`Leave ${factory.name}?`}
          message="You stop seeing its chats, plans and queue, and your work there stops. A teammate can invite you again."
          tone="danger"
          confirm={{ label: 'Leave', destructive: true, onClick: leave }}
          onCancel={() => setLeaving(false)}
        />
      ) : null}
    </div>
  );
}

/** Its own local models in this Mac's picker (BLG-1626), when it has one on its loopback. */
function ModelsHereGroup({ factory }: { readonly factory: FactoryView }) {
  const { client } = useBeluga();
  const [used, changed] = useModelsHere(client);
  const [said, setSaid] = useState<string>();
  const ports = runnerPorts(factory.runners);
  if (!ports.length) return null;
  const row = factoryModelsRow({ client, factory, used, say: setSaid, changed });
  const models = ports.flatMap((p) => p.models).join(', ');
  return (
    <Group title={`Its Models on ${upFirst(thisComputer())}`}>
      <Row label="Use Its Models Here" detail={said ?? `${models}, in Local model as ${factory.name}’s models. Greyed while it’s offline.`}>
        <Switch on={row.on} label="Use Its Models Here" onChange={row.turn} />
      </Row>
    </Group>
  );
}

function RequestRow({ factory, request }: { readonly factory: FactoryView; readonly request: JoinRequest }) {
  const call = useFactoryCall();
  const now = useClock(true, 30_000);
  return (
    <div data-join-request={request.peerId}>
      <Row label={request.name} detail={`Asked ${longAgo(request.at, now)}`} name>
        <Button size="small" onClick={() => void call('factory.requests.decline', [factory.id, request.peerId], `Declined ${request.name}.`)}>
          Decline
        </Button>
        <Button size="small" variant="primary" onClick={() => void call('factory.requests.approve', [factory.id, request.peerId], `${request.name} is in ${factory.name} now.`)}>
          Approve
        </Button>
      </Row>
    </div>
  );
}

const workLine = (m: Member): string => {
  const parts = [m.running ? `${m.running} running` : '', m.queued ? `${m.queued} waiting` : ''].filter(Boolean);
  return parts.length ? parts.join(', ') : 'Nothing running';
};

function MemberRow({ factory, member, you }: { readonly factory: FactoryView; readonly member: Member; readonly you: string | undefined }) {
  const call = useFactoryCall();
  const [removing, setRemoving] = useState(false);
  const isYou = member.peerId === you;
  const to = member.role === 'admin' ? 'member' : 'admin';
  const may = mayChangeRole(factory, member.peerId, to);
  const menu: ActionItem[] = [
    { label: to === 'admin' ? 'Make Admin' : 'Make Member', icon: 'person', disabled: !may, ...(may ? {} : { hint: 'A factory keeps at least one admin' }), onSelect: () => void call('factory.members.setRole', [factory.id, member.peerId, to], `${member.name} is ${to === 'admin' ? 'an admin' : 'a member'} now.`) },
    ...(isYou ? [] : [{ label: `Remove ${member.name}…`, icon: 'x' as const, danger: true, separate: true, onSelect: () => setRemoving(true) }]),
  ];
  return (
    <div data-member={member.peerId}>
      <Row
        label={isYou ? `${member.name} (you)` : member.name}
        name
        detail={
          <span>
            <PresenceDot state={member.online ? 'online' : 'offline'} size={7} /> {member.online ? 'Online' : 'Offline'} · {workLine(member)}
          </span>
        }
      >
        <span className={s.rowDetail} data-role={member.role}>
          {roleWord(member.role)}
        </span>
        {factory.you.role === 'admin' ? (
          <ActionsDropdown items={menu}>
            <IconButton icon="more" label={`More for ${member.name}`} />
          </ActionsDropdown>
        ) : null}
      </Row>
      {removing ? (
        <Alert
          title={`Remove ${member.name} from ${factory.name}?`}
          message="Their chats and work there stay; they no longer see the factory. An admin can invite them again."
          tone="danger"
          confirm={{ label: 'Remove', destructive: true, onClick: () => (setRemoving(false), void call('factory.members.remove', [factory.id, member.peerId], `${member.name} was removed.`)) }}
          onCancel={() => setRemoving(false)}
        />
      ) : null}
    </div>
  );
}
