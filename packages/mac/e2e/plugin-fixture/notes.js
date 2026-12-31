/** What every page of this plugin shares: the notes, kept with beluga.storage under one key per project. */
export const keyOf = (project) => `notes:${project.id}`;
export const read = async (project) => (await beluga.storage.get(keyOf(project))) ?? [];
export const write = (project, notes) => beluga.storage.set(keyOf(project), notes);

/** All notes with their project's id, the newest first. */
export async function latest() {
  const all = await beluga.storage.all();
  return Object.entries(all)
    .filter(([key]) => key.startsWith('notes:'))
    .flatMap(([key, notes]) => notes.map((note) => ({ ...note, project: key.slice('notes:'.length) })))
    .sort((a, b) => b.at - a.at);
}

export const element = (tag, props = {}, ...children) => {
  const el = Object.assign(document.createElement(tag), props);
  el.append(...children);
  return el;
};
