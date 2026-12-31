/**
 * What both pages share: the notes, one key each in beluga.storage, and which one is open.
 * The other page hears each change (`beluga.on('storage')`), so the list follows what you write.
 *
 * A note that you share with a project's team is in beluga.shared instead: the same calls, and the
 * same note on everyone's computer (`beluga.on('shared')`). Its id here says which project it is in.
 */
const PREFIX = 'note:';
const OPEN = 'open';
const CHAT = 'chat:';
const TEAM = 'team:';

/** The project and the key of a shared note's id. */
const placeOf = (id) => {
  if (!id.startsWith(TEAM)) return undefined;
  const cut = id.lastIndexOf(':');
  return { project: id.slice(TEAM.length, cut), key: PREFIX + id.slice(cut + 1) };
};
export const teamId = (project, key) => `${TEAM}${project}:${key.slice(PREFIX.length)}`;
export const projectOf = (id) => placeOf(id)?.project;

const shape = ({ key, value, by, at }, project, name) => ({ ...value, id: teamId(project, key), at, by, team: name });

/** The projects with a team that this plugin may share with, or could: { id, name, sharing, people }. */
export async function teams() {
  const { projects } = await beluga.state();
  const all = await Promise.all(projects.map(async (p) => ({ ...p, ...(await beluga.team.in(p.id).people()) })));
  return all.filter((p) => p.sharing !== 'none');
}

/** All notes, the newest first: { id, text, at, chat?, by?, team? }. */
export async function all() {
  const [kept, on] = await Promise.all([beluga.storage.all(), teams()]);
  const mine = Object.entries(kept)
    .filter(([key]) => key.startsWith(PREFIX))
    .map(([key, note]) => ({ ...note, id: key.slice(PREFIX.length) }));
  const ours = await Promise.all(on.filter((p) => p.sharing === 'on').map(async (p) => (await beluga.shared.in(p.id).entries(PREFIX)).map((e) => shape(e, p.id, p.name))));
  return [...mine, ...ours.flat()].sort((a, b) => b.at - a.at);
}

export async function read(id) {
  const at = placeOf(id);
  if (!at) return beluga.storage.get(PREFIX + id);
  const [entry, chat, { projects }] = await Promise.all([beluga.shared.in(at.project).entry(at.key), beluga.storage.get(CHAT + id), beluga.state()]);
  return entry && { ...shape(entry, at.project, projects.find((p) => p.id === at.project)?.name ?? ''), chat: chat ?? undefined };
}
export async function write(id, note) {
  const at = placeOf(id);
  if (!at) return beluga.storage.set(PREFIX + id, note);
  // The chat about it is yours alone.
  if (note.chat) await beluga.storage.set(CHAT + id, note.chat);
  return beluga.shared.in(at.project).set(at.key, { text: note.text });
}
export async function remove(id) {
  const at = placeOf(id);
  if (!at) return beluga.storage.remove(PREFIX + id);
  await beluga.storage.remove(CHAT + id);
  return beluga.shared.in(at.project).remove(at.key);
}

/** Your note becomes the team's → its new id. */
export async function share(id, note, project) {
  const key = PREFIX + id;
  await beluga.shared.in(project).set(key, { text: note.text });
  await beluga.storage.remove(key);
  return teamId(project, key);
}
/** What lost when two wrote at the same time, newest first. */
export const older = (id) => {
  const at = placeOf(id);
  return at ? beluga.shared.in(at.project).older(at.key) : Promise.resolve([]);
};

export const opened = () => beluga.storage.get(OPEN);
export const open = (id) => beluga.storage.set(OPEN, id);

/** Keeps a new empty note and opens it. */
export async function add(id = newId()) {
  await write(id, { text: '', at: Date.now() });
  await open(id);
  return id;
}
export const newId = () => Date.now().toString(36);

/** Its first line is its name. */
export const nameOf = (note) => note?.text.trim().split('\n', 1)[0].slice(0, 80) || 'New note';
