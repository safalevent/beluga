import { createHash } from 'node:crypto';
import { REDACTED } from '../../../shared/steps.js';
import { cleanWords } from '../mask.js';
import { LEARNED_MAX } from '../model.js';
import { BotFolder, type Entry, namesPrivate } from './folder.js';
import type { BotApp, BroughtAs, BroughtBot, BroughtFolder, BroughtText, BroughtTime, NotTaken } from './model.js';
import { mapSchedule } from './schedule.js';

/**
 * What a folder of another app holds that a whale can take over. Only files known by name are opened.
 * Nothing in them is run or followed: it is text, and the person reads it before it becomes a whale's.
 *
 * The layouts, read in the apps' own repositories in December 2026:
 * - OpenClaw: ~/.openclaw/workspace and workspace-<agent> with AGENTS.md, SOUL.md, IDENTITY.md, USER.md,
 *   MEMORY.md, memory/<day>.md and skills/<name>/SKILL.md. Its schedules are in state/openclaw.sqlite,
 *   beside sign-ins, so that file is never opened; older versions wrote cron/jobs.json, and its own
 *   `automations list --all --json` prints the same jobs.
 * - Hermes Agent: ~/.hermes, and profiles/<name> laid out the same, with SOUL.md, memories/MEMORY.md,
 *   memories/USER.md (entries between §), skills/<group>/<name>/SKILL.md and cron/jobs.json.
 */

const TEXT_MOST = 64 * 1024;
const JOBS_MOST = 1024 * 1024;
const BOTS_MOST = 20;
const TIMES_MOST = 50;
const SKILLS_MOST = 40;
/** The newest days of a memory that is written a file a day. */
const DAYS_MOST = 14;
const FACTS_MOST = 40;
/** What a job is asked, at most. */
const PROMPT_MOST = 6_000;
export const AUTOMATIONS_FILE = 'automations.json';

const INSTRUCTIONS = ['agents.md', 'claude.md', 'instructions.md', 'prompt.md', 'heartbeat.md'];
const PERSONALITY = ['soul.md', 'persona.md', 'identity.md'];
/** One of these makes a folder a bot's. */
const MAKES_A_BOT = new Set(['agents.md', 'soul.md', 'identity.md', 'instructions.md', 'persona.md']);
const NOT_FOR_HERE: Readonly<Record<string, string>> = {
  'bootstrap.md': 'It is only for that bot’s first start',
  'boot.md': 'It is only for when that app starts',
};

const join = (...parts: readonly string[]): string => parts.filter(Boolean).join('/');
const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === 'object' && v !== null && !Array.isArray(v);
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
const line = (t: string, most: number): string => t.replace(/\s+/g, ' ').trim().slice(0, most);
const named = (entries: readonly Entry[], name: string, is: Entry['is'] = 'file'): Entry | undefined => entries.find((e) => e.is === is && e.name.toLowerCase() === name);
const isBots = (entries: readonly Entry[]): boolean => entries.some((e) => e.is === 'file' && MAKES_A_BOT.has(e.name.toLowerCase()));

/** The value of a field in an IDENTITY.md ("- **Name:** Pip"), when it was filled in. */
function fieldOf(identity: string, name: string): string | undefined {
  const m = new RegExp(`^[ \\t]*[-*]?[ \\t]*\\**${name}\\**[ \\t]*:\\**[ \\t]*(.+)$`, 'im').exec(identity);
  const value = m?.[1]?.replace(/[*_`]/g, '').trim();
  return value && !/^[([<]/.test(value) ? value : undefined;
}

/** Lines about the person that can stand alone, for them to tick. */
export function factsIn(about: string): string[] {
  const lines = about.replace(/<!--[\s\S]*?-->/g, '').replace(/^---\n[\s\S]*?\n---\n/, '').split(/\n|§/);
  const plain = lines.filter((l) => !/^\s*#/.test(l)).map((l) => line(l.replace(/^\s*(?:[-*+]|\d+\.)\s+/, '').replace(/[*`]/g, ''), LEARNED_MAX + 1));
  return [...new Set(plain.filter((l) => l.length >= 4 && l.length <= LEARNED_MAX && !/:$/.test(l) && !l.includes(REDACTED) && /\p{L}/u.test(l) && !/^_.*_$/.test(l)))].slice(0, FACTS_MOST);
}

const VARIABLE = /\$\{?([A-Z][A-Z0-9_]{2,60})\}?|\b([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*_(?:KEY|TOKEN|SECRET|PASSWORD|URL))\b/g;
/** That app's own, and what a shell always has. */
const NOT_ASKED = /^(?:OPENCLAW|CLAWDBOT|MOLTBOT|HERMES)_|^(?:HOME|PATH|USER|SHELL|PWD|TMPDIR|LANG|ARGUMENTS)$/;
const SERVICES = ['Gmail', 'Google Calendar', 'Slack', 'Telegram', 'WhatsApp', 'Discord', 'Signal', 'iMessage', 'Notion', 'Linear', 'Jira', 'Todoist', 'Trello', 'Airtable', 'HubSpot', 'Home Assistant', 'Spotify'];

const variablesIn = (all: string): string[] => [...new Set([...all.matchAll(VARIABLE)].map((m) => (m[1] ?? m[2])!))].filter((v) => !NOT_ASKED.test(v)).sort().slice(0, 30);
// By their names as they are written: "a signal" is a word, "Signal" is the app.
const servicesIn = (all: string): string[] => SERVICES.filter((s) => new RegExp(`(?<![\\p{L}\\d])${s}(?![\\p{L}\\d])`, 'u').test(all));

interface Job {
  readonly agent?: string;
  readonly time: BroughtTime;
}

/** The jobs in a cron/jobs.json, of either app: a list, or an object with one, or one by id. */
export function jobsIn(json: string, now: number, zone: string): Job[] {
  let data: unknown;
  try {
    data = JSON.parse(json.replace(/^\uFEFF/, ''));
  } catch {
    return [];
  }
  const held = isRecord(data) ? data.jobs : data;
  const jobs = Array.isArray(held) ? held : isRecord(held) ? Object.entries(held).map(([id, j]) => (isRecord(j) ? { id, ...j } : j)) : [];
  return jobs.filter(isRecord).slice(0, TIMES_MOST).map((j, i): Job => {
    const payload = isRecord(j.payload) ? j.payload : undefined;
    const state = isRecord(j.state) ? j.state : undefined;
    const prompt = cleanWords(text(payload ? (payload.message ?? payload.text) : j.prompt)).slice(0, PROMPT_MOST);
    const ahead = j.nextRunAtMs ?? state?.nextRunAtMs;
    const next = typeof ahead === 'number' ? ahead : Date.parse(text(j.next_run_at));
    const { said, ...when } = mapSchedule(j.schedule, { now, zone, bareIsUtc: payload !== undefined, ...(Number.isNaN(next) ? {} : { next }), ...(text(j.timezone) ? { tz: text(j.timezone) } : {}) });
    const why = !prompt
      ? 'It runs a program and asks the bot nothing. Beluga runs no program of another app'
      : isRecord(j.trigger) || text(j.monitor_script) || text(j.monitor_url)
        ? 'A program of that app decides if it runs'
        : isRecord(j.activeHours)
          ? 'It runs only between two times of the day, and a whale has no such schedule'
          : undefined;
    const agent = text(j.agentId);
    return {
      ...(agent ? { agent } : {}),
      time: {
        id: line(text(j.id) || text(j.jobId) || `job-${i + 1}`, 80),
        name: line(cleanWords(text(j.name)), 80) || line(prompt, 50) || 'A job',
        prompt,
        said: line(cleanWords(said), 120),
        on: j.enabled !== false && text(j.state) !== 'paused' && !text(j.paused_at),
        ...(why ? { why } : when),
      },
    };
  });
}

/** What of a folder's own list isn't taken, and why. Nothing of it was opened. */
function leftOf(entries: readonly Entry[], taken: (e: Entry) => boolean, at: string): NotTaken[] {
  const rest = entries.filter((e) => !taken(e));
  const each = (names: readonly Entry[], why: string): NotTaken[] => (names.length ? [{ what: `${names.slice(0, 6).map((e) => join(at, e.name)).join(', ')}${names.length > 6 ? ` and ${names.length - 6} more` : ''}`, why }] : []);
  const links = rest.filter((e) => e.is === 'link');
  const secret = rest.filter((e) => e.is !== 'link' && (namesPrivate(e.name) || /^(?:agents|identity|devices|state|config\.ya?ml|(?:openclaw|clawdbot|moltbot)\.json)$/i.test(e.name)));
  const others = rest.filter((e) => !links.includes(e) && !secret.includes(e) && !NOT_FOR_HERE[e.name.toLowerCase()] && !/^\.(?:git|DS_Store)/.test(e.name));
  return [
    ...rest.filter((e) => e.is === 'file' && NOT_FOR_HERE[e.name.toLowerCase()]).map((e) => ({ what: join(at, e.name), why: NOT_FOR_HERE[e.name.toLowerCase()]! })),
    ...each(secret, 'It can hold keys, sign-ins or conversations. Beluga didn’t open it'),
    ...each(links, 'It is a link to another place, and Beluga follows none'),
    ...each(others, 'A whale has no use for it. Beluga didn’t open it'),
  ];
}

async function skillsIn(folder: BotFolder, at: string): Promise<{ readonly files: readonly string[]; readonly left: readonly NotTaken[] }> {
  const files: string[] = [];
  const left: NotTaken[] = [];
  // The skills that app brings along itself are not this bot's.
  const own = new Set(((await folder.read(join(at, '.bundled_manifest'), TEXT_MOST))?.text ?? '').split('\n').map((l) => l.split(':')[0]!.trim()).filter(Boolean));
  let theirs = 0;
  const walk = async (dir: string, depth: number): Promise<void> => {
    for (const e of await folder.list(dir)) {
      if (e.is !== 'folder' || e.name.startsWith('.')) continue;
      const here = join(dir, e.name);
      const inIt = await folder.list(here);
      const skill = named(inIt, 'skill.md');
      if (!skill) {
        if (depth < 3) await walk(here, depth + 1);
      } else if (own.has(e.name)) theirs++;
      else if (files.length < SKILLS_MOST) {
        files.push(join(here, skill.name));
        if (inIt.length > 1) left.push({ what: `The other files of the skill ${e.name}`, why: 'Only a skill’s text comes along, to read. Its programs don’t' });
      } else left.push({ what: `The skill ${e.name}`, why: `${SKILLS_MOST} skills come along at most` });
    }
  };
  await walk(at, 1);
  return { files, left: [...left, ...(theirs ? [{ what: `${theirs} skills that came with that app`, why: 'They are that app’s own' }] : [])] };
}

interface Where {
  readonly id: string;
  readonly at: string;
  readonly label: string;
  /** Its name when its files say none: a profile's or an agent's. */
  readonly called?: string;
  readonly jobs: readonly BroughtTime[];
  readonly skills: readonly string[];
  /** Its folders that are bots of their own. */
  readonly others?: ReadonlySet<string>;
}

async function readBot(folder: BotFolder, w: Where): Promise<BroughtBot> {
  const entries = await folder.list(w.at);
  const texts: BroughtText[] = [];
  const left: NotTaken[] = [];
  let keys = 0;
  const load = async (file: string): Promise<{ readonly text: string; readonly cut: boolean } | undefined> => {
    const got = await folder.read(file, TEXT_MOST);
    if (!got?.text.trim()) return undefined;
    const clean = cleanWords(got.text);
    keys += clean.split(REDACTED).length - got.text.split(REDACTED).length;
    return { text: clean, cut: got.cut };
  };
  const take = async (file: string, as: BroughtAs): Promise<void> => {
    const got = await load(file);
    if (!got) {
      left.push({ what: file, why: file.split('/').some(namesPrivate) ? 'Its name says that it holds a secret. Beluga didn’t open it' : 'It is empty, or Beluga couldn’t read it as text' });
      return;
    }
    // The same words under two names (AGENTS.md and CLAUDE.md) come once.
    if (!texts.some((t) => t.text === got.text)) texts.push({ file, as, text: got.text, ...(got.cut ? { cut: true as const } : {}) });
  };
  for (const name of INSTRUCTIONS) for (const e of entries.filter((x) => x.is === 'file' && x.name.toLowerCase() === name)) await take(join(w.at, e.name), 'instructions');
  for (const name of PERSONALITY) for (const e of entries.filter((x) => x.is === 'file' && x.name.toLowerCase() === name)) await take(join(w.at, e.name), 'personality');
  const memories = named(entries, 'memories', 'folder');
  const inMemories = memories ? await folder.list(join(w.at, memories.name)) : [];
  const about = named(entries, 'user.md') ?? named(inMemories, 'user.md');
  const memory = named(entries, 'memory.md');
  if (memory) await take(join(w.at, memory.name), 'memory');
  for (const e of inMemories.filter((x) => x.is === 'file' && /\.md$/i.test(x.name) && x !== about)) await take(join(w.at, memories!.name, e.name), 'memory');
  const daily = named(entries, 'memory', 'folder');
  if (daily) {
    const days = (await folder.list(join(w.at, daily.name))).filter((e) => e.is === 'file' && /\.md$/i.test(e.name)).reverse();
    for (const e of days.slice(0, DAYS_MOST)) await take(join(w.at, daily.name, e.name), 'memory');
    if (days.length > DAYS_MOST) left.push({ what: `${days.length - DAYS_MOST} older files in ${join(w.at, daily.name)}`, why: `The newest ${DAYS_MOST} come along` });
  }
  const tools = named(entries, 'tools.md');
  if (tools) await take(join(w.at, tools.name), 'reference');
  for (const file of w.skills) await take(file, 'skill');
  const aboutFile = about && join(w.at, about === named(entries, 'user.md') ? '' : memories!.name, about.name);
  const facts = aboutFile ? factsIn((await load(aboutFile))?.text ?? '') : [];
  if (aboutFile) left.push({ what: aboutFile, why: facts.length ? 'Only the lines about you that you tick come along' : 'It has no short lines about you' });
  const known = new Set([...INSTRUCTIONS, ...PERSONALITY, 'user.md', 'memory.md', 'tools.md', AUTOMATIONS_FILE]);
  const folders = new Set(['memory', 'memories', 'skills', 'cron', 'profiles']);
  left.push(...leftOf(entries, (e) => (e.is === 'file' ? known.has(e.name.toLowerCase()) : e.is === 'folder' && (folders.has(e.name.toLowerCase()) || (w.others?.has(e.name) ?? false))), w.at));
  const identity = texts.find((t) => /(?:^|\/)identity\.md$/i.test(t.file))?.text ?? '';
  const name = fieldOf(identity, 'name') ?? w.called;
  const all = [...texts.filter((t) => t.as !== 'memory').map((t) => t.text), ...w.jobs.map((j) => j.prompt)].join('\n');
  return { id: w.id, ...(name ? { name: line(name, 60) } : {}), label: w.label, texts, times: w.jobs, facts, left, variables: variablesIn(all), services: servicesIn(all), keys };
}

const HOW_JOBS = `Its schedules are in a database that also holds sign-ins, so Beluga didn’t open it. To bring them, have OpenClaw write them down with “openclaw automations list --all --json > ~/.openclaw/${AUTOMATIONS_FILE}”, then look again`;

export interface LookWith {
  readonly now: number;
  readonly zone: string;
}

/** Whether this folder is one app's own home, by how it is laid out. */
function appOf(entries: readonly Entry[]): BotApp {
  const has = (name: string, is: Entry['is'] = 'file'): boolean => named(entries, name, is) !== undefined;
  if (['openclaw.json', 'clawdbot.json', 'moltbot.json'].some((n) => has(n)) || entries.some((e) => e.is === 'folder' && /^workspace(?:$|[-.])/i.test(e.name))) return 'openclaw';
  return has('soul.md') && (has('config.yaml') || has('memories', 'folder') || has('profiles', 'folder')) ? 'hermes' : 'markdown';
}

export async function lookIn(dir: string, { now, zone }: LookWith): Promise<BroughtFolder> {
  const folder = await BotFolder.open(dir);
  const entries = await folder.list('');
  const app = appOf(entries);
  const jobsAt = async (at: string): Promise<Job[]> => jobsIn((await folder.read(join(at, 'cron/jobs.json'), JOBS_MOST))?.text ?? '', now, zone);
  const childBots = async (at: string, inIt: readonly Entry[], but: RegExp): Promise<string[]> => {
    const out: string[] = [];
    for (const e of inIt) if (e.is === 'folder' && !e.name.startsWith('.') && !but.test(e.name) && !namesPrivate(e.name) && isBots(await folder.list(join(at, e.name)))) out.push(e.name);
    return out;
  };
  const bots: BroughtBot[] = [];
  let left: NotTaken[] = [];
  const add = async (w: Where): Promise<void> => {
    if (bots.length < BOTS_MOST) bots.push(await readBot(folder, w));
    else left = [...left, { what: w.label, why: `${BOTS_MOST} bots at a time` }];
  };
  const withSkills = async (at: string, w: Omit<Where, 'skills'>, more: readonly string[] = []): Promise<void> => {
    const skills = await skillsIn(folder, join(at, 'skills'));
    await add({ ...w, skills: [...skills.files, ...more].slice(0, SKILLS_MOST) });
    const last = bots.at(-1);
    if (last?.id === w.id && skills.left.length) bots[bots.length - 1] = { ...last, left: [...last.left, ...skills.left] };
  };

  if (app === 'openclaw') {
    const spaces: Array<{ readonly at: string; readonly agent: string; readonly others: ReadonlySet<string> }> = [];
    for (const e of entries.filter((x) => x.is === 'folder' && /^workspace(?:$|[-.])/i.test(x.name))) {
      const inIt = await folder.list(e.name);
      const inner = await childBots(e.name, inIt, /^(?:skills|memory|canvas)$/i);
      if (isBots(inIt)) spaces.push({ at: e.name, agent: /^workspace[-.](.+)$/i.exec(e.name)?.[1] ?? 'main', others: new Set(inner) });
      spaces.push(...inner.map((n) => ({ at: join(e.name, n), agent: n, others: new Set<string>() })));
    }
    const written = await folder.read(AUTOMATIONS_FILE, JOBS_MOST);
    const jobs = written ? jobsIn(written.text, now, zone) : await jobsAt('');
    const first = spaces.find((s) => s.agent === 'main') ?? spaces[0];
    // A job of an agent whose workspace isn't here is nobody's: it never goes to another one.
    const whose = (j: Job): string | undefined => (j.agent && j.agent !== 'main' ? spaces.find((s) => s.agent.toLowerCase() === j.agent!.toLowerCase()) : first)?.at;
    const lost = jobs.filter((j) => !whose(j));
    const shared = await skillsIn(folder, 'skills');
    for (const s of spaces) await withSkills(s.at, { id: s.at, at: s.at, label: s.at, jobs: jobs.filter((j) => whose(j) === s.at).map((j) => j.time), others: s.others, ...(s.agent !== 'main' && s.agent !== 'default' ? { called: s.agent } : {}) }, shared.files);
    const hidden = !written && named(entries, 'state', 'folder') !== undefined;
    left = [...left, ...shared.left, ...lost.map((j) => ({ what: `“${j.time.name}”`, why: `The workspace of its agent ${line(j.agent ?? '', 40)} isn’t in this folder` })), ...(hidden ? [{ what: 'Its schedules', why: HOW_JOBS }] : []), ...leftOf(entries, (e) => e.is !== 'link' && (/^(?:workspace.*|skills|cron|automations\.json)$/i.test(e.name) || (hidden && e.name === 'state')), '')];
  } else {
    if (isBots(entries)) await withSkills('', { id: '.', at: '', label: folder.root.split(/[\\/]/).at(-1) ?? 'The folder', jobs: (await jobsAt('')).map((j) => j.time) });
    const at = app === 'hermes' ? 'profiles' : '';
    const children = app === 'hermes' ? await childBots(at, await folder.list(at), /^$/) : isBots(entries) ? [] : await childBots('', entries, /^(?:node_modules|skills|memory|memories)$/i);
    for (const n of children) await withSkills(join(at, n), { id: join(at, n), at: join(at, n), label: n, called: n, jobs: (await jobsAt(join(at, n))).map((j) => j.time) });
  }
  const version = createHash('sha256').update(JSON.stringify([app, bots])).digest('hex').slice(0, 32);
  return { dir: folder.root, app, version, bots, left };
}
