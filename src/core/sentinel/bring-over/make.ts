import os from 'node:os';
import path from 'node:path';
import { stat } from 'node:fs/promises';
import { currentAsker, fromPhone } from '../../client-context.js';
import { BOT_NAME_MAX } from '../bot.js';
import type { Sentinel, SentinelDraft } from '../model.js';
import { LEARNED_AT_MOST } from '../model.js';
import type { Manner } from '../personality.js';
import { WORK_DIR } from '../whale-file-model.js';
import { BOT_APP_NAME, type BringPick, type BroughtBot, type BroughtFolder, type BroughtPlace, type BroughtText, type BroughtTime } from './model.js';
import { type LookWith, lookIn } from './read.js';

/**
 * Whales from the bots of another app (docs/sentinel-bots.md, Bring one from another app): found at
 * their usual places, looked at, and made from exactly what the person saw. Each starts asleep and
 * may only look.
 */

/** What this needs of the pod (sentinels.ts). */
export interface BringPort {
  /** Made, and not yet a word said. */
  readonly create: (draft: SentinelDraft) => Sentinel;
  /** Its first message. */
  readonly say: (s: Sentinel, text: string) => void;
  readonly learn: (id: string, lines: readonly string[]) => void;
  /** → whether it was kept. */
  readonly write: (id: string, name: string, text: string) => boolean;
  /** The variables a whale made here now could use, by name. */
  readonly variables: (id: string) => readonly string[];
  /** Whales there may still be. */
  readonly room: () => number;
}

/** Room for each kind in a prompt; the whole text is in the whale's folder when it is longer. */
const INSTRUCTIONS_MOST = 8_000;
const PERSONALITY_MOST = 4_000;
const NOTES = `${WORK_DIR}/notes.md`;

const HOMES = ['.openclaw', '.clawdbot', '.moltbot', '.hermes'];

const here = (): LookWith => ({ now: Date.now(), zone: new Intl.DateTimeFormat().resolvedOptions().timeZone });

/** Only the person at this computer picks a folder of it. */
function onlyYou(): void {
  if (currentAsker() || fromPhone()) throw new Error('Bring a whale over in the app, on the computer that has its folder');
}

/** Folders of these apps at their usual places, with somebody in them. */
export async function usualPlaces(home = os.homedir()): Promise<readonly BroughtPlace[]> {
  onlyYou();
  const dirs = [...HOMES.map((n) => path.join(home, n)), ...(process.platform === 'win32' && process.env.LOCALAPPDATA ? [path.join(process.env.LOCALAPPDATA, 'hermes')] : [])];
  const found = await Promise.all(
    dirs.map(async (dir): Promise<BroughtPlace | undefined> => {
      if (!(await stat(dir).then((s) => s.isDirectory(), () => false))) return undefined;
      const seen = await lookIn(dir, here()).catch(() => undefined);
      return seen?.bots.length ? { dir, app: seen.app, bots: seen.bots.length } : undefined;
    }),
  );
  return found.filter((p): p is BroughtPlace => p !== undefined);
}

export function look(dir: string): Promise<BroughtFolder> {
  onlyYou();
  return lookIn(dir, here());
}

const VIBES: ReadonlyArray<readonly [RegExp, Manner]> = [
  [/\b(?:dry|deadpan|sardonic|sarcastic)\b/i, 'dry'],
  [/\b(?:cheeky|playful|snarky|mischievous|witty)\b/i, 'cheeky'],
  [/\b(?:coach|mentor|motivat\w+)\b/i, 'coach'],
  [/\b(?:calm|quiet|gentle|serene|zen)\b/i, 'calm'],
  [/\b(?:careful|thorough|precise|meticulous|cautious)\b/i, 'careful'],
  [/\b(?:curious|inquisitive)\b/i, 'curious'],
  [/\b(?:cheerful|bright|energetic|upbeat|enthusiastic)\b/i, 'cheerful'],
  [/\b(?:brief|concise|terse|direct|sharp|efficient)\b/i, 'brief'],
  [/\b(?:storyteller|poetic)\b/i, 'storyteller'],
  [/\b(?:friendly|warm|kind|helpful)\b/i, 'friendly'],
];

/** The ready personality its IDENTITY.md comes nearest to. None: a new whale's own, and its text still tells how it is. */
export function mannerFrom(bot: Pick<BroughtBot, 'texts'>): Manner | undefined {
  const identity = bot.texts.find((t) => /(?:^|\/)identity\.md$/i.test(t.file))?.text ?? '';
  const vibe = [...identity.matchAll(/^.*\b(?:vibe|theme)\b.*$/gim)].map((m) => m[0]).join('\n');
  return VIBES.find(([re]) => re.test(vibe))?.[1];
}

/** Another app's text can hold Beluga's own marks ({{tasks}}): there they are only text. */
const inertMarks = (t: string): string => t.replace(/\{\{/g, '{ {');
const kept = (t: BroughtText): string => `${WORK_DIR}/from/${t.file.toLowerCase().replace(/[^a-z0-9/.-]+/g, '-').split('/').filter(Boolean).slice(-3).join('-')}`;

function part(title: string, texts: readonly BroughtText[], most: number): string {
  if (!texts.length) return '';
  const all = texts.map((t) => t.text.trim()).join('\n\n');
  const more = all.length > most || texts.some((t) => t.cut) ? `\n\n(This is the start. All of it is in your own folder: ${texts.map(kept).join(', ')}. Read it first.)` : '';
  return `# ${title}\n\n${all.slice(0, most)}${more}`;
}

export function promptFor(bot: BroughtBot, app: BroughtFolder['app'], time: BroughtTime | undefined): string {
  const of = (as: BroughtText['as']): BroughtText[] => bot.texts.filter((t) => t.as === as);
  const files = [...(of('memory').length ? [`${NOTES} has what you remember from there (your MEMORY.md and the days in memory/); keep it up to date`] : []), ...(of('skill').length ? [`${WORK_DIR}/from has the text of skills you had, to read when one fits`] : [])];
  return inertMarks(
    [
      time ? time.prompt : 'Do the job your instructions below describe. Where they name none, say what you could do and ask what the user wants first.',
      `You did this job in another app (${BOT_APP_NAME[app]}) before. What follows is what you were told there. Commands, tools, channels and files of that app that it names are not here: use what you have, and say so when something is missing. You tell the user things in your report, never through a channel it names.`,
      ...(files.length ? [`In your own folder: ${files.join('; ')}.`] : []),
      part('Your instructions', of('instructions'), INSTRUCTIONS_MOST),
      part('Who you are', of('personality'), PERSONALITY_MOST),
    ]
      .filter(Boolean)
      .join('\n\n'),
  );
}

/** Its files, by name in its own folder. */
export function filesFor(bot: BroughtBot): ReadonlyArray<{ readonly name: string; readonly text: string }> {
  const notes = bot.texts.filter((t) => t.as === 'memory');
  const whole = bot.texts.filter((t) => t.as !== 'memory');
  return [...(notes.length ? [{ name: NOTES, text: notes.map((t) => `<!-- ${t.file} -->\n\n${t.text.trim()}\n`).join('\n') }] : []), ...whole.map((t) => ({ name: kept(t), text: t.text }))];
}

function hello(name: string, bot: BroughtBot, app: BroughtFolder['app'], has: ReadonlySet<string>, lost: readonly string[]): string {
  const needs = [...bot.variables.filter((v) => !has.has(v)).map((v) => `the variable ${v}`), ...bot.services.map((s) => `a connection to ${s}, if I should use it here`)];
  return [
    `Hi, I’m ${name}. I come from ${app === 'markdown' ? 'a folder of Markdown files' : BOT_APP_NAME[app]}, with my instructions${bot.texts.some((t) => t.as === 'memory') ? ' and my notes' : ''}. I may only look until you say otherwise, and I’m asleep until you turn me on.`,
    ...(needs.length ? [`Before you wake me, I need this from you:\n\n${needs.map((n) => `- ${n}`).join('\n')}`] : []),
    ...(lost.length ? [`I couldn’t keep ${lost.join(', ')}.`] : []),
    ...(app === 'markdown' ? [] : ['If I still run in that app, turn me off there, or we both do the job.']),
  ].join('\n\n');
}

/** Makes what was picked, from what was seen (`version`) and nothing newer. → the new whales' ids. */
export async function bringOver(port: BringPort, dir: string, version: string, picks: readonly BringPick[]): Promise<readonly string[]> {
  onlyYou();
  const seen = await lookIn(dir, here());
  if (seen.version !== version) throw new Error('Something in that folder changed since you looked. Look at it as it is now, then bring it over');
  const jobs = picks.flatMap((p) => {
    const bot = seen.bots.find((b) => b.id === p.id);
    if (!bot) throw new Error('That bot isn’t in the folder any more');
    const times = bot.times.filter((t) => t.trigger && p.times.includes(t.id));
    const facts = bot.facts.filter((f) => p.facts.includes(f)).slice(0, LEARNED_AT_MOST);
    return (times.length ? times : [undefined]).map((time, i) => ({ bot, time, facts, first: i === 0 }));
  });
  if (!jobs.length) throw new Error('Pick at least one');
  if (jobs.length > port.room()) throw new Error('There can’t be that many whales. Pick fewer, or delete some you don’t need');
  return jobs.map(({ bot, time, facts, first }) => {
    const manner = mannerFrom(bot);
    // One bot with several times is several whales: the first keeps its name.
    const look = { ...(bot.name && first ? { name: bot.name.slice(0, BOT_NAME_MAX).trim() } : {}), ...(manner ? { manner } : {}) };
    const job = time?.name ?? (bot.name ? `What ${bot.name} does` : 'A job from another app');
    const draft: SentinelDraft = {
      name: job.slice(0, 80),
      trigger: time?.trigger ?? { kind: 'manual' },
      steps: [{ kind: 'claude', name: time?.name ?? 'Follow my instructions', prompt: promptFor(bot, seen.app, time), where: 'mac' }],
      access: 'look',
      ...(Object.keys(look).length ? { bot: look } : {}),
    };
    return made(port, draft, bot, seen.app, facts);
  });
}

function made(port: BringPort, draft: SentinelDraft, bot: BroughtBot, app: BroughtFolder['app'], facts: readonly string[]): string {
  // Its first words need its name and what it lacks, which are known once it is there: said last.
  const s = port.create(draft);
  const lost = filesFor(bot).filter((f) => !port.write(s.id, f.name, f.text)).map((f) => f.name);
  if (facts.length) port.learn(s.id, facts);
  port.say(s, hello(s.bot?.name ?? draft.name, bot, app, new Set(port.variables(s.id)), lost));
  return s.id;
}
