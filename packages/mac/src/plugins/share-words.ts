/** What sharing a plugin's data with a team means, in the same words wherever you are asked. */

export const namesOf = (people: readonly string[]): string => (people.length <= 2 ? people.join(' and ') : `${people.slice(0, 2).join(', ')} and ${people.length - 2} more`);

export const shareTitle = (plugin: string, project: string): string => `Share ${plugin} on ${project}?`;

export const shareWords = (plugin: string, people: readonly string[]): string =>
  `What ${plugin} keeps for this project goes to ${namesOf(people) || 'its team'} when they use ${plugin} too, and theirs comes to you. You can stop in Settings › Plugins.`;
