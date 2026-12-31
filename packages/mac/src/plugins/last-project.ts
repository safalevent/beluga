/** The project each screen of a plugin was on last, in this window's own storage. */
const KEY = 'beluga.plugins.projects.v1';

const read = (): Readonly<Record<string, string>> => {
  try {
    const kept = JSON.parse(localStorage.getItem(KEY) ?? '{}') as unknown;
    return typeof kept === 'object' && kept !== null ? (kept as Record<string, string>) : {};
  } catch {
    return {};
  }
};

export const lastProject = (plugin: string, screen: string): string | undefined => read()[`${plugin}/${screen}`];
export const keepProject = (plugin: string, screen: string, project: string): void => localStorage.setItem(KEY, JSON.stringify({ ...read(), [`${plugin}/${screen}`]: project }));
