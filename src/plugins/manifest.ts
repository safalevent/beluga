import { z } from 'zod';

/**
 * A plugin's `beluga-plugin.json` (docs/plugins.md): what it adds or changes, and what it may do.
 * The one place its shape is said: the daemon reads it, Settings shows it. Browser-safe: zod only.
 */

export const MANIFEST_FILE = 'beluga-plugin.json';

/** The API a plugin is written for. A plugin that asks for a newer one says so instead of half working. */
export const PLUGIN_API = 1;

const id = z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/, 'lowercase letters, digits and - (up to 40)');
const words = (max: number): z.ZodString => z.string().trim().min(1).max(max);

/** Whether a path stays in the plugin's own folder, as written ("ui/page.html"). Links are checked again when it is read. */
export const isInside = (p: string): boolean => p.length > 0 && !/^([\\/]|[A-Za-z]:)/.test(p) && !/[\\\0]/.test(p) && !p.split('/').includes('..');

const file = z.string().max(400).refine(isInside, 'a path inside the plugin’s folder, like ui/page.html');

/** One origin a plugin's pages may reach: https (or wss), a host, maybe `*.` and a port. */
const origin = z.string().max(200).regex(/^(https|wss):\/\/(\*\.)?[a-z0-9]([a-z0-9.-]*[a-z0-9])?(:\d{1,5})?$/i, 'an https:// address without a path');

/** Beluga's own places in the sidebar's bar. */
export const OWN_PLACES = ['chats', 'work', 'sentinel', 'files'] as const;
export type OwnPlace = (typeof OWN_PLACES)[number];
const ownPlace = z.enum(OWN_PLACES);

/** Where a place can be: beside Beluga's own in the bar, on a row of its own in the same card, or as a row at the top of the sidebar. */
export const PLACE_AT = ['bar', 'row', 'sidebar'] as const;
export type PlaceAt = (typeof PLACE_AT)[number];

const command = z.array(z.string().max(2000)).min(1).max(40);

const ProgramSchema = z.strictObject({
  id,
  /** The program and its arguments. No shell reads them. `${plugin}`, `${project}`, `${port}` and `${data}` are filled in. */
  command,
  /** The same on Windows, when it differs. */
  windows: command.optional(),
  /** One for each project (it gets `${project}`), or one for the whole computer. */
  per: z.enum(['project', 'computer']).default('project'),
  /** The page it serves, once this path answers. */
  path: z.string().max(400).startsWith('/').default('/'),
  /** More variables for it. */
  env: z.record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]{0,99}$/), z.string().max(4000)).optional(),
  /** What must be installed for it to run, in words. */
  needs: words(200).optional(),
  /** Asked before an update stops it: a path that answers `{"busy": false}` when it may. Anything else, and no answer, is "not now". */
  busy: z.string().max(400).startsWith('/').optional(),
});

const ScreenSchema = z
  .strictObject({
    id,
    title: words(60),
    subtitle: words(120).optional(),
    /** The page Beluga draws: one of the plugin's files… */
    page: file.optional(),
    /** …or the page one of its programs serves. */
    program: id.optional(),
    /** It is about one project: its place lists your projects, and the page gets the one you pick. */
    per: z.enum(['project', 'computer']).default('computer'),
    /**
     * `beside`: next to the sidebar. `wide`: the whole window, but for the sidebar's bottom card, above which the page ends.
     * `around`: the same, and the page reaches the bottom beside the card: it keeps clear of it (`--corner-w`, `--corner-h`).
     */
    layout: z.enum(['beside', 'wide', 'around']).default('beside'),
    /** Before a project is ready for it: these files are missing, so Beluga offers to set it up with a chat. */
    setup: z
      .strictObject({ missing: z.array(file).min(1).max(10), text: words(400), button: words(30).default('Set It Up'), prompt: words(8000) })
      .optional(),
  })
  .refine((s) => Boolean(s.page) !== Boolean(s.program), 'a screen has a page or a program');

const PlaceSchema = z.strictObject({
  id,
  label: words(16),
  /** A Beluga icon's name ("book"), or an SVG file in the plugin. */
  icon: z.string().min(1).max(400).default('grid'),
  hint: words(120).optional(),
  /** Where it starts out. You can move it (Settings › Plugins, or a right-click on it), and your choice wins. */
  at: z.enum(PLACE_AT).default('bar'),
  /** Takes this place's spot in the bar. */
  replaces: ownPlace.optional(),
  /** The page in the sidebar while it is picked. Left out: its screens (and your projects, for one that is per project). */
  list: file.optional(),
  /** The screen that opens with it. */
  screen: id.optional(),
});

const SectionSchema = z.strictObject({
  id,
  title: words(40),
  page: file,
  /** Which place's sidebar it is in, and where. */
  in: ownPlace.default('chats'),
  at: z.enum(['top', 'bottom']).default('bottom'),
  height: z.number().int().min(24).max(600).default(120),
});

export const ManifestSchema = z
  .strictObject({
    $schema: z.string().max(400).optional(),
    id,
    name: words(40),
    version: z.string().trim().min(1).max(40).default('0.1.0'),
    api: z.number().int().min(1).default(1),
    description: words(400).optional(),
    author: words(80).optional(),
    homepage: z.url({ protocol: /^https?$/ }).max(400).optional(),
    icon: file.optional(),
    /**
     * `read`: your projects' and chats' names and states. `chats`: start chats and write in them. `beluga`: call anything Beluga can do.
     * `team`: keep data that a project's team shares. `notify`: send you notifications.
     */
    permissions: z.array(z.enum(['read', 'chats', 'beluga', 'team', 'notify'])).max(5).default([]),
    /** The addresses its pages may reach. None: no network. */
    network: z.array(origin).max(20).default([]),
    /** Style sheets for the Beluga window. */
    styles: z.array(file).max(10).default([]),
    sidebar: z
      .strictObject({
        /** `fit`: side by side. `scroll`: a row that scrolls. `hover`: small icons that open up under the pointer. */
        bar: z.enum(['fit', 'scroll', 'hover']).optional(),
        places: z.array(PlaceSchema).max(8).default([]),
        sections: z.array(SectionSchema).max(8).default([]),
        hide: z.array(ownPlace).max(4).default([]),
        rename: z.partialRecord(ownPlace, words(16)).default({}),
        /** Places in the order you want them: Beluga's names, or your places' ids. The rest follow. */
        order: z.array(z.string().max(80)).max(20).default([]),
      })
      .optional(),
    screens: z.array(ScreenSchema).max(12).default([]),
    /** In ⌘K. Each opens a screen, or is sent to the plugin's `background` page and its mod as an event. */
    commands: z.array(z.strictObject({ id, title: words(60), hint: words(120).optional(), icon: z.string().max(40).optional(), screen: id.optional() })).max(30).default([]),
    /** A page nobody sees, running while the plugin is on: badges, toasts, what its commands do. */
    background: file.optional(),
    programs: z.array(ProgramSchema).max(6).default([]),
    /** A module that runs inside the Beluga window itself and can change anything there: a full mod. */
    mod: file.optional(),
    /** The mod can't undo what it did: a reload of the plugin reloads the window. */
    modReloadsWindow: z.boolean().optional(),
  })
  .superRefine((m, ctx) => {
    const problem = (message: string): void => void ctx.addIssue({ code: 'custom', message });
    const twice = (what: string, list: ReadonlyArray<{ readonly id: string }>): void => {
      const seen = new Set<string>();
      for (const x of list) {
        if (seen.has(x.id)) problem(`two ${what} are called "${x.id}"`);
        seen.add(x.id);
      }
    };
    twice('screens', m.screens);
    twice('programs', m.programs);
    twice('commands', m.commands);
    twice('places', m.sidebar?.places ?? []);
    twice('sections', m.sidebar?.sections ?? []);
    const screens = new Set(m.screens.map((x) => x.id));
    const programs = new Map(m.programs.map((x) => [x.id, x]));
    for (const p of m.sidebar?.places ?? []) {
      if (p.screen && !screens.has(p.screen)) problem(`the place "${p.id}" opens the screen "${p.screen}", which isn't in screens`);
      if (!p.screen && !p.list) problem(`the place "${p.id}" needs a screen or a list`);
      if ((OWN_PLACES as readonly string[]).includes(p.id)) problem(`the place "${p.id}" has one of Beluga's own names: use another id, and "replaces" to take its spot`);
    }
    for (const c of m.commands) if (c.screen && !screens.has(c.screen)) problem(`the command "${c.id}" opens the screen "${c.screen}", which isn't in screens`);
    for (const x of m.screens) {
      const program = x.program ? programs.get(x.program) : undefined;
      if (x.program && !program) problem(`the screen "${x.id}" shows the program "${x.program}", which isn't in programs`);
      if (program?.per === 'project' && x.per !== 'project') problem(`the screen "${x.id}" shows a program that runs per project, so it needs "per": "project"`);
      if (x.setup && x.per !== 'project') problem(`the screen "${x.id}" has a setup, so it needs "per": "project"`);
    }
  });

export type Manifest = z.infer<typeof ManifestSchema>;
export type ManifestScreen = Manifest['screens'][number];
export type ManifestPlace = NonNullable<Manifest['sidebar']>['places'][number];
export type ManifestSection = NonNullable<Manifest['sidebar']>['sections'][number];
export type ManifestProgram = Manifest['programs'][number];

/** The manifest in a file's text, or what is wrong with it in words an author can act on. */
export function readManifest(text: string): { readonly ok: true; readonly manifest: Manifest } | { readonly ok: false; readonly problems: readonly string[] } {
  let raw: unknown;
  try {
    raw = JSON.parse(text.replace(/^\uFEFF/, ''));
  } catch (err) {
    return { ok: false, problems: [`${MANIFEST_FILE} is not valid JSON: ${err instanceof Error ? err.message : String(err)}`] };
  }
  const r = ManifestSchema.safeParse(raw);
  if (!r.success) return { ok: false, problems: r.error.issues.slice(0, 12).map((i) => (i.path.length ? `${i.path.join('.')}: ${i.message}` : i.message)) };
  if (r.data.api > PLUGIN_API) return { ok: false, problems: [`This plugin needs a newer Beluga (plugin API ${r.data.api}; this one has ${PLUGIN_API}).`] };
  return { ok: true, manifest: r.data };
}

/**
 * What a plugin may do, as one list a person agreed to: a plugin whose list grows on a reload waits
 * for a new yes (plugins.ts). `mod` and `programs` come from what it has, never from what it says.
 */
export function abilitiesOf(m: Manifest): string[] {
  // A screen's setup starts a chat with the plugin's words, so it is `chats` whether the manifest says so or not.
  const permissions = m.screens.some((s) => s.setup) ? [...new Set([...m.permissions, 'chats'])] : m.permissions;
  return [...permissions, ...(m.programs.length ? ['programs'] : []), ...(m.mod ? ['mod'] : []), ...(m.styles.length ? ['styles'] : []), ...m.network.map((n) => `network:${n}`)];
}

export interface AbilityWords {
  readonly ability: string;
  readonly title: string;
  readonly detail: string;
  /** With it, a plugin can do all you can: said apart, before the rest. */
  readonly full?: true;
}

/** Abilities in plain words, the strongest first. */
export function abilityWords(abilities: readonly string[]): AbilityWords[] {
  const out: AbilityWords[] = [];
  const has = (a: string): boolean => abilities.includes(a);
  if (has('mod')) out.push({ ability: 'mod', title: 'Change anything in Beluga', detail: 'Its code runs inside the Beluga window. It can see what you see, and do all that you can do there.', full: true });
  if (has('programs')) out.push({ ability: 'programs', title: 'Run programs on this computer', detail: 'They run as you, and can read and change your files.', full: true });
  if (has('beluga')) out.push({ ability: 'beluga', title: 'Use everything in Beluga as you', detail: 'Start agents, merge their work, run commands, read chats and change settings.', full: true });
  if (has('chats')) out.push({ ability: 'chats', title: 'Start chats and write in them', detail: 'Your agents act on what it writes. They ask you before they run a command.' });
  if (has('team')) out.push({ ability: 'team', title: 'Work with a project’s team', detail: 'It sees who is on the team. It shares what it keeps for a project only after you say yes for that project.' });
  if (has('notify')) out.push({ ability: 'notify', title: 'Send you notifications', detail: 'In the bell and on your phone. You can turn them off.' });
  if (has('read')) out.push({ ability: 'read', title: 'See your projects and chats', detail: 'Their names, folders and whether an agent works. Not what was said.' });
  if (has('styles')) out.push({ ability: 'styles', title: 'Change how Beluga looks', detail: 'Colours, fonts and layout, everywhere in the window.' });
  const hosts = abilities.filter((a) => a.startsWith('network:')).map((a) => a.slice('network:'.length).replace(/^\w+:\/\//, ''));
  if (hosts.length) out.push({ ability: 'network', title: 'Reach the internet', detail: `Only ${hosts.join(', ')}.` });
  return out;
}
