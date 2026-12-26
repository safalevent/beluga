import { useMemo } from 'react';
import { chatsToMention } from '@beluga/core/chat-links/resolve.js';
import { parseChatRef } from '@beluga/shared/chat-ref.js';
import { workspaceMentions } from '@beluga/core/mentions.js';
import { projectsToFind } from '@beluga/core/sentinel/whose.js';
import { roomAgentTags } from '@beluga/shared/agent-tags.js';
import { shareNameOf } from '@beluga/shared/share-names.js';
import { isOpen } from '@beluga/core/board/model.js';
import type { TaskMention } from '@beluga/shared/task-refs.js';
import { CHAT_KIND, ChatChip, TaskChip } from '../tasks/TaskRef.js';
import { Icon, type IconName } from '../components/Icon.js';
import { openFactorySettings } from '../factory/settings/open-settings.js';
import { PlaceIcon } from '../machines/PlaceIcon.js';
import { usePlaceTags } from '../machines/use-place-tags.js';
import { useActions } from '../lib/actions.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { type MentionKind, type MentionRef, type MentionWorld } from './mentions.js';
import s from './mention.module.css';

/**
 * A mention that names someone or something real, drawn as a pill: a friend, a Claude, a
 * project, a worktree, a folder, a file or a task. A click opens it (a friend's conversation, the
 * project, the worktree, the file, the task).
 */

const ICON: Readonly<Record<MentionKind, IconName>> = { friend: 'person', claude: 'claude', project: 'grid', workspace: 'branch', folder: 'folder', file: 'file', task: 'task', chat: 'chat', image: 'image', worktree: 'branch', key: 'key', command: 'sparkles', time: 'clock', place: 'server' };
const WHAT: Readonly<Record<MentionKind, string>> = { friend: 'Friend', claude: 'Agent', project: 'Project', workspace: 'Worktree', folder: 'Folder', file: 'File', task: 'Task', chat: 'Chat', image: 'Image', worktree: 'Worktree', key: 'Key', command: 'Command', time: 'Time', place: 'Place' };

/** The worktree a conversation is in ("ws:<id>"), if it is one. */
export const worktreeOf = (channel: string | undefined): string | undefined => (channel?.startsWith('ws:') ? channel.slice(3) : undefined);

/**
 * The board's tasks as "@BLG-24" can name them (archived ones aren't offered). With `here` (the
 * project you're in), the other projects' tasks say which project they're in.
 */
export function useTaskMentions(here?: string): readonly TaskMention[] {
  const issues = useApp((st) => st.board.issues);
  const projects = useApp((st) => st.projects);
  return useMemo(() => {
    const nameOf = (id: string): string => projects.find((p) => p.id === id)?.name ?? 'another project';
    return issues
      .filter((i) => !i.archivedAt)
      .map((i) => ({ key: i.key, title: i.title, status: i.status, open: isOpen(i.status), ...(here && i.projectId !== here ? { elsewhere: nameOf(i.projectId) } : {}), ...(i.aliases?.length && !i.movedTo ? { aliases: i.aliases } : {}) }));
  }, [issues, projects, here]);
}

/**
 * What mentions can name in this conversation (its worktree's files, when it has one). `tasks`:
 * "@BLG-24" names a task on your board (only for your own words: someone else's key may be theirs).
 * `project`: the one you're in, so the list can keep the others' tasks apart. In the group chat,
 * each agent's own tag ("@codex", "@bob:codex") names it too. Places ("@lucebox") as tasks: in your own words.
 */
export function useMentionWorld(channel: string | undefined, { tasks: withTasks = false, project }: { tasks?: boolean; project?: string | undefined } = {}): MentionWorld {
  const friends = useApp((st) => st.network.friends);
  const taskList = useTaskMentions(project);
  const tasks = withTasks ? taskList : undefined;
  const placeList = usePlaceTags();
  const places = withTasks ? placeList : undefined;
  const peers = useApp((st) => st.peers);
  const projects = useApp(projectsToFind);
  const selfId = useApp((st) => st.selfId);
  const dirCache = useApp((st) => st.dirCache);
  const runtimes = useApp((st) => st.runtimes);
  const ws = worktreeOf(channel);
  const room = channel === 'room';
  return useMemo(() => {
    const share = ws ? shareNameOf(ws) : undefined;
    return {
      friends: friends.map((f) => ({ name: f.name, peerId: f.peerId })),
      peers: peers.map((p) => ({ name: p.name, peerId: p.peerId })),
      projects: projects.filter((p) => p.root).map((p) => ({ name: p.name, id: p.id })),
      workspaces: workspaceMentions(projects),
      ...(share ? { entries: (dir: string) => dirCache[`${selfId}:${share}/${dir}`] } : {}),
      ...(tasks ? { tasks } : {}),
      ...(places ? { places } : {}),
      ...(room ? { agents: roomAgentTags(peers, selfId, runtimes).map((a) => ({ tag: a.tag, mark: a.mark })) } : {}),
    };
  }, [friends, peers, projects, selfId, dirCache, ws, tasks, places, room, runtimes]);
}

/**
 * The chats "@" can name in `channel`. `on`: only while an "@" is being typed, as each title reads
 * the log. Text, not the list: a pick built fresh each time never settles (#185).
 */
export function useChatMentions(channel: string, on: boolean): ReadonlyArray<{ readonly title: string; readonly ref: string; readonly hint: string }> {
  const picked = useApp((st) => (on ? JSON.stringify(chatsToMention(st, channel).map((c) => ({ title: c.title, ref: c.ref, hint: c.ownership === 'shared' ? 'Shared with you' : CHAT_KIND[c.kind] }))) : ''));
  return useMemo(() => (picked ? (JSON.parse(picked) as Array<{ title: string; ref: string; hint: string }>) : []), [picked]);
}

export function MentionPill({ mention }: { mention: MentionRef }) {
  // A task is the board's own live chip (its status, key and title; a click opens it).
  if (mention.kind === 'task') return <TaskChip taskKey={mention.id ?? mention.label} />;
  // A chat is its live chip too (its title of now; a click opens it).
  const chat = mention.kind === 'chat' ? parseChatRef(mention.id ?? '') : undefined;
  if (chat) return <ChatChip target={chat} raw={mention.label} />;
  return <Pill mention={mention} />;
}

function Pill({ mention }: { mention: MentionRef }) {
  const { client, ui } = useBeluga();
  const actions = useActions();
  const open = (): void => {
    const go = (view: Parameters<typeof client.store.dispatch>[0] & { type: 'view' }): void => void client.store.dispatch(view);
    if (mention.kind === 'friend' && mention.id) go({ type: 'view', view: { kind: 'conversation', id: `dm:${mention.id}` } });
    else if (mention.kind === 'project' && mention.id) go({ type: 'view', view: { kind: 'project', id: mention.id } });
    else if (mention.kind === 'workspace' && mention.id) go({ type: 'view', view: { kind: 'workspace', id: mention.id, tab: 'chat' } });
    else if (mention.place?.factoryId) openFactorySettings(ui, mention.place.factoryId);
    else if (mention.place) ui.patch({ settings: 'computers' });
    else if (mention.path) actions.openLink({ kind: 'local', path: mention.path, dir: mention.kind === 'folder' });
  };
  const clickable = mention.kind !== 'claude';
  return (
    <button type="button" className={s.pill} data-kind={mention.kind} disabled={!clickable} title={`${WHAT[mention.kind]}: ${mention.label}`} aria-label={`${WHAT[mention.kind]} ${mention.label}`} onClick={open}>
      {mention.place ? <PlaceIcon place={mention.place} size={11} /> : <Icon name={mention.mark ?? ICON[mention.kind]} size={11} />}
      <span>{mention.label}</span>
    </button>
  );
}
