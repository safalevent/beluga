/** Words that say you want something, not what it is. */
const SMALL = new Set('a an the i me my we our you your it its to of for with and or in on at by from that this which when so want wants would like need needs please can could should be is are have has show shows make add give let see get'.split(' '));

/** A short name for a plugin, from what you said it should do: its first words that carry meaning. You can write another. */
export function nameFrom(idea: string): string {
  const words = (idea.match(/[\p{L}\p{N}]+/gu) ?? []).filter((w) => !SMALL.has(w.toLowerCase())).slice(0, 3);
  return words.map((w) => w[0]!.toUpperCase() + w.slice(1)).join(' ').slice(0, 40).trim();
}

/** A new issue on Beluga with your idea in it. Nothing is sent: you read it on GitHub first. */
export function ideaIssueUrl(repo: string, idea: string): string {
  const words = idea.trim();
  const first = words.split(/[\n.]/, 1)[0]!.trim();
  const body = ['**What should Beluga do?**', '', words, '', '**When would you use it?**', '', ''].join('\n');
  return `${repo}/issues/new?${new URLSearchParams({ title: `Idea: ${first}`.slice(0, 120), body }).toString()}`;
}
