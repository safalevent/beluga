import { z } from 'zod';
import { pluginId, type PluginFacts, type PluginTeams } from './plugin-teams.js';
import { MAX_KEY } from './shared-store.js';

/**
 * What a plugin may ask of its team's data, by name: one door for its pages (over the window), its
 * mod and its programs (program-api.ts), so all of them have the same checks. Nothing here says yes
 * for you: sharing starts in Beluga's own screens.
 */

const key = z.string().min(1).max(MAX_KEY);
const prefix = z.string().max(MAX_KEY).nullish();
const Note = z.strictObject({ title: z.string().trim().min(1).max(140), body: z.string().trim().max(400).default(''), screen: pluginId.optional(), ref: z.string().max(400).optional() });
const opt = <T extends z.ZodType>(t: T) => t.nullish().transform((v) => v ?? undefined);

const ARGS = {
  people: z.tuple([]),
  'shared.get': z.tuple([key]),
  'shared.entry': z.tuple([key]),
  'shared.all': z.tuple([prefix]).or(z.tuple([])),
  'shared.entries': z.tuple([prefix]).or(z.tuple([])),
  'shared.set': z.tuple([key, z.json(), opt(z.strictObject({ if: z.string().max(80).optional() }))]).or(z.tuple([key, z.json()])),
  'shared.remove': z.tuple([key]),
  'shared.older': z.tuple([key]),
  say: z.tuple([z.string().trim().min(1).max(80), z.json()]).or(z.tuple([z.string().trim().min(1).max(80)])),
  here: z.tuple([z.json()]).or(z.tuple([])),
  claim: z.tuple([key, opt(z.strictObject({ minutes: z.number().min(0.1).max(1440).optional(), note: z.string().trim().max(200).optional() }))]).or(z.tuple([key])),
  release: z.tuple([key]),
  claims: z.tuple([]),
  tell: z.tuple([z.string().regex(/^[\w-]{0,40}$/), Note]),
  notify: z.tuple([Note]),
} as const;
export type TeamCall = keyof typeof ARGS;
export const isTeamCall = (name: string): name is TeamCall => Object.hasOwn(ARGS, name);

export interface CallFrom {
  readonly plugin: string;
  readonly project?: string | undefined;
  /** Which page or program: it doesn't hear its own changes. */
  readonly via?: string | undefined;
}

const problem = (name: string, err: z.ZodError): Error => new Error(`${name}: ${err.issues.slice(0, 3).map((i) => `${i.path.join('.')} ${i.message}`.trim()).join(', ')}`);

export async function teamCall(teams: PluginTeams, facts: PluginFacts | undefined, from: CallFrom, name: string, raw: readonly unknown[]): Promise<unknown> {
  if (!facts?.on) throw new Error('This plugin is off');
  if (!isTeamCall(name)) throw new Error(`There is no ${name}`);
  const need = name === 'notify' ? 'notify' : 'team';
  if (!facts[need]) throw new Error(`Add "${need}" to "permissions" in beluga-plugin.json to use this`);
  const { plugin, project, via } = from;
  const read = <K extends TeamCall>(k: K): z.output<(typeof ARGS)[K]> => {
    const r = ARGS[k].safeParse(raw);
    if (!r.success) throw problem(name, r.error);
    return r.data as z.output<(typeof ARGS)[K]>;
  };
  if (name === 'notify') return teams.notify(plugin, read('notify')[0], project);
  if (!project) throw new Error('Say which project: this page is not about one');
  switch (name) {
    case 'people':
      read('people');
      return teams.people(plugin, project);
    case 'shared.get':
      return teams.entry(plugin, project, read('shared.get')[0])?.value;
    case 'shared.entry':
      return teams.entry(plugin, project, read('shared.entry')[0]);
    case 'shared.all':
      return Object.fromEntries(teams.entries(plugin, project, read('shared.all')[0] ?? '').map((e) => [e.key, e.value]));
    case 'shared.entries':
      return teams.entries(plugin, project, read('shared.entries')[0] ?? '');
    case 'shared.set': {
      const [k, value, o] = read('shared.set');
      return teams.set(plugin, project, k, value, { base: o?.if, via });
    }
    case 'shared.remove':
      return void teams.set(plugin, project, read('shared.remove')[0], null, { via });
    case 'shared.older':
      return teams.older(plugin, project, read('shared.older')[0]);
    case 'say': {
      const [topic, data] = read('say');
      return teams.say(plugin, project, topic, data ?? null, via);
    }
    case 'here':
      return teams.hereNow(plugin, project, read('here')[0] ?? null, via);
    case 'claim': {
      const [k, o] = read('claim');
      return teams.claim(plugin, project, k, { ...o, via });
    }
    case 'release':
      return teams.release(plugin, project, read('release')[0], via);
    case 'claims':
      read('claims');
      return teams.claims(plugin, project);
    case 'tell': {
      const [to, note] = read('tell');
      return teams.tell(plugin, project, to, note);
    }
  }
}
