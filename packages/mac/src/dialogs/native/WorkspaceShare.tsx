import { useState } from 'react';
import type { WsRole } from '@beluga/protocol.js';
import { type ShareLevel, forksAt, grantOfLevel, levelOf, menuLevel, withSecrets } from '@beluga/shared/share-levels.js';
import { inviteChoice } from '@beluga/ui/invite-menus.js';
import { findWorkspace } from '@beluga/ui/workspace-models.js';
import { handoffPeople, worktreeShareRows, type WorktreeShareRow } from '@beluga/ui/worktree-share.js';
import { cannotTake } from '@beluga/net/mesh/features.js';
import { presenceOf } from '@beluga/core/friend-share-people.js';
import { Icon, type IconName } from '../../components/Icon.js';
import { type ActionItem, ActionsDropdown } from '../../components/SpecMenu.js';
import { Avatar, Button, IconButton } from '../../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { openNet } from '../../network/net-sheets.js';
import { openSheet } from '../../lib/sheets.js';
import { Select } from '../settings-controls.js';
import type { NativeMenuProps } from './index.js';
import { Choice, Sheet, Tag } from './parts.js';
import { SendCopySheet, type TakeOver } from './SendCopy.js';
import { type Access, SecretsSwitch, SharePicker, accessOptions } from './SharePicker.js';
import s from './sharing.module.css';

/**
 * Share a workspace with just this one worktree's people (BLG-340, redone in BLG-1086): pick a friend
 * and they're in, able to chat; each person's row says what they can do, changed in place, with a
 * "With secrets" switch beside "Can fork". Friends get it over the Beluga network with nobody in a
 * room. Sending a worktree to someone (BLG-967, what Hand off was) is the sheet's other page, and the
 * rarer things (an invite link, a handoff note, What Forks Bring) are behind its •••.
 */
export function WorkspaceShareSheet({ menu, close }: NativeMenuProps<'ws_share'>) {
  const api = useApi();
  const { ui, client } = useBeluga();
  const ws = useApp((st) => findWorkspace(st.projects, menu.id));
  const project = useApp((st) => st.projects.find((p) => p.workspaces.some((w) => w.id === menu.id)));
  const self = useApp((st) => st.self);
  const network = useApp((st) => st.network);
  const peers = useApp((st) => st.peers);
  const members = useApp((st) => st.members);
  const projectShares = useApp((st) => st.projectShares);
  const projects = useApp((st) => st.projects);
  const [sending, setSending] = useState(Boolean(menu.takeOver));
  if (!ws) return null;
  // A chat says chat, never worktree.
  const what = ws.kind === 'chat' ? 'chat' : 'worktree';
  const rows = worktreeShareRows({ peers, self, members, network, projectShares, projects }, ws.id);
  const said = (p: Promise<unknown>): void => void p.catch((err: unknown) => toast(client, err instanceof Error ? err.message : String(err), 'warn'));
  // A worktree with a branch can be forked to a friend's computer (BLG-1019), or sent to them; a chat can't. A Plastic task with none (pending changes, Straight to P) too: its pending work goes as a shelve.
  const branch = ws.kind === 'worktree' && Boolean(ws.branch || ws.plasticTask);
  const forks = branch && Boolean(project?.root);
  const set = (row: WorktreeShareRow, access: ShareLevel | 'none'): void => {
    const where = { peerId: row.peerId, workspaceId: ws.id, ...(project ? { projectId: project.id } : {}) };
    const grant = access === 'none' ? undefined : grantOfLevel(access);
    if (row.via === 'room') said(!grant ? api.sharing.remove(ws.id, row.peerId) : api.sharing.invite(ws.id, row.peerId, grant.role));
    else said(!grant ? api.sharing.unshareFriend(where) : api.sharing.shareWithFriend({ ...where, role: grant.role, fork: grant.fork }));
  };
  const shared = rows.filter((r) => r.access !== 'none');
  // Only friends are picked here; someone in your room who isn't one is invited from their name, or by link.
  const candidates = rows.flatMap((r) => {
    const friend = r.access === 'none' ? network.friends.find((f) => f.peerId === r.peerId) : undefined;
    if (!friend) return [];
    const why = r.via === 'network' ? cannotTake(friend.name, friend.beluga, 'share.project', friend.online) : undefined;
    return [{ peerId: r.peerId, name: r.name, ...(why ? { why } : {}) }];
  });
  const add = (peerId: string): void => {
    const row = rows.find((r) => r.peerId === peerId);
    if (row) set(row, 'contribute');
  };
  const takeOver: TakeOver | undefined = branch
    ? {
        candidates: handoffPeople({ peers, self, network }).map((p) => ({
          peerId: p.peerId,
          name: p.name,
          detail: p.via === 'room' ? 'In your room' : p.online ? 'Friend' : 'Friend · offline: it waits for them',
          ...(p.why ? { why: p.why } : {}),
        })),
        check: (peerId) => api.remote.canHandOff(ws.id, peerId),
        onTakeOver: (peerId) => {
          said(api.remote.handoff(ws.id, peerId));
          close();
        },
      }
    : undefined;
  if (sending && takeOver) return <SendCopySheet name={ws.name} takeOver={takeOver} back={() => setSending(false)} close={close} />;
  const none = !network.enabled ? 'Turn on the Beluga network in Settings to share with friends.' : network.friends.length ? 'All your friends have it.' : 'No friends yet.';
  const more: ActionItem[] = [
    self?.host ? { label: 'Invite by Link…', icon: 'link', onSelect: () => ui.openMenu({ kind: 'invite_link', ...inviteChoice(project?.root ? project.id : undefined) }) } : { label: 'Add a Friend…', icon: 'people', onSelect: () => (close(), openNet({ kind: 'add_friend' })) },
    { label: 'Write a Handoff Note', icon: 'fileText', onSelect: () => said(api.remote.handoffNote(ws.id)) },
    ...(branch ? [{ label: 'What Forks Bring…', icon: 'branch' as const, onSelect: () => (close(), openSheet({ kind: 'fork_carry', wsId: ws.id })) }] : []),
  ];
  return (
    <Sheet
      title={`Share “${ws.name}”`}
      subtitle={`People you add see this ${what} and can ask your agent.`}
      icon="share"
      close={close}
      footer={
        <>
          <ActionsDropdown items={more} align="start">
            <IconButton icon="more" label="More sharing options" />
          </ActionsDropdown>
          {takeOver ? (
            <Button icon="send" onClick={() => setSending(true)}>
              Send a Copy…
            </Button>
          ) : null}
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        </>
      }
    >
      <div className={s.stack}>
      <SharePicker candidates={candidates} onAdd={add} none={none} />
      <div className={s.list} role="list" aria-label="People with access">
        {self ? (
          <div role="listitem" className={s.item}>
            <Avatar name={self.name} id={self.peerId} size={24} />
            <span className={s.itemText}>
              <span className={s.itemTitle}>{self.name} (you)</span>
            </span>
            <Tag>Owner</Tag>
          </div>
        ) : null}
        {shared.map((row) => {
          const friend = network.friends.find((f) => f.peerId === row.peerId);
          const presence = friend ? presenceOf({ network, peers }, row.peerId) : undefined;
          const level = row.access === 'none' ? undefined : levelOf(row.access, row.fork);
          // Picking "Can fork" again keeps its secrets switch as it was.
          const choose = (a: Access): void => set(row, a === 'none' ? 'none' : withSecrets(a, level === 'secrets'));
          return (
            <div key={row.peerId} role="listitem" className={s.item}>
              <Avatar name={row.name} id={row.peerId} size={24} />
              <span className={s.itemText}>
                <span className={s.itemTitle}>
                  {row.name} {presence && presence.state !== 'online' ? <Tag tone="muted">{presence.label}</Tag> : row.wholeProject ? <Tag tone="muted">whole project</Tag> : null}
                </span>
              </span>
              {level && forksAt(level) ? <SecretsSwitch name={row.name} on={level === 'secrets'} onChange={(on) => set(row, on ? 'secrets' : 'fork')} /> : null}
              <Select<Access> label={`Access for ${row.name}`} value={level ? menuLevel(level) : 'none'} options={accessOptions(forks && row.via === 'network')} onChange={choose} />
            </div>
          );
        })}
      </div>
      </div>
    </Sheet>
  );
}

/** From a person: put them into one of your workspaces, one click each. */
export function InvitePersonSheet({ menu, close }: NativeMenuProps<'invite_person'>) {
  const api = useApi();
  const peer = useApp((st) => st.peers.find((p) => p.peerId === menu.peerId));
  const projects = useApp((st) => st.projects);
  const members = useApp((st) => st.members);
  const [role, setRole] = useState<WsRole>('contribute');
  const [filter, setFilter] = useState('');
  if (!peer) return null;
  const list = projects
    .flatMap((p) => p.workspaces.filter((w) => !w.archived && !w.external).map((w) => ({ w, label: p.root ? `${p.name} › ${w.name}` : w.name })))
    .filter((x) => x.label.toLowerCase().includes(filter.trim().toLowerCase()));
  return (
    <Sheet
      title={`Invite ${peer.name} to a Workspace`}
      subtitle={`${peer.name} sees its conversation and files${role === 'contribute' ? ', and can ask your agent there' : ''}.`}
      badge={<Avatar name={peer.name} id={peer.peerId} size={36} />}
      close={close}
      footer={
        <>
          <span />
          <Button variant="primary" onClick={close}>
            Done
          </Button>
        </>
      }
    >
      <div className={s.field} style={{ gridTemplateColumns: '1fr auto' }}>
        <input className={s.input} placeholder="Filter workspaces" aria-label="Filter workspaces" value={filter} onChange={(e) => setFilter(e.target.value)} />
        <Choice<WsRole>
          label="They can"
          value={role}
          options={[
            { value: 'contribute', label: 'Work here' },
            { value: 'view', label: 'Follow' },
          ]}
          onChange={setRole}
        />
      </div>
      <div className={s.list} role="list" aria-label="Workspaces">
        {list.slice(0, 60).map(({ w, label }) => {
          const now = members[w.id]?.[peer.peerId];
          const icon: IconName = w.kind === 'chat' ? 'chat' : w.kind === 'main' ? 'folder' : 'branch';
          return (
            <div key={w.id} role="listitem" className={s.item} aria-label={label}>
              <Icon name={icon} size={14} className={s.itemIcon} />
              <div className={s.itemText}>
                <span className={s.itemTitle}>{label}</span>
                <span className={s.itemDetail}>{w.kind === 'chat' ? 'Chat' : w.kind === 'main' ? 'Main folder' : (w.branch ?? 'Worktree')}</span>
              </div>
              {now === role ? (
                <Tag tone="accent">
                  <Icon name="check" size={10} /> {now === 'contribute' ? 'Works here' : 'Follows'}
                </Tag>
              ) : (
                <Button size="small" onClick={() => void api.sharing.invite(w.id, peer.peerId, role)}>
                  {now ? (role === 'contribute' ? 'Let Work' : 'Make Follower') : 'Invite'}
                </Button>
              )}
            </div>
          );
        })}
        {list.length ? null : <div className={s.empty}>No workspaces match.</div>}
      </div>
    </Sheet>
  );
}
