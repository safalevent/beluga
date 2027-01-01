import { z } from 'zod';

/**
 * Your plugins (docs/plugins.md): add a folder or a zip, turn one on or off, reload it, and what its
 * pages ask of Beluga. The desktop app's: the phone has none. Browser-safe: zod only.
 */

const id = z.string().min(1).max(40);
const name = z.string().min(1).max(80);
const project = z.string().min(1).max(200);
const where = z.string().min(1).max(4096);
/** A page's value to keep: anything JSON has (its size is checked where it's written). */
const json = z.json();

export const PLUGINS_API = {
  // A plugin's folder (read in place) or its zip (unpacked) → { id, updated }. It starts off.
  'plugins.add': { args: z.tuple([where]) },
  // A new one that works, in a folder of its own inside this one (null: Beluga's place for yours) → { id, dir }.
  'plugins.create': { args: z.tuple([where.nullish(), z.string().trim().min(1).max(40)]) },
  // A copy of yours to change, of one from a zip or the example; on in its place when it was on → { id, dir }.
  'plugins.copy': { args: z.tuple([id]) },
  // The chat that changes it, kept for the next time.
  'plugins.keepChat': { args: z.tuple([id, z.string().min(1).max(200)]) },
  // Turn it on, agreeing to these abilities (the ones shown; refused when it wants others by now).
  // The boolean: its new versions install by themselves (a Git clone). With a new version that waits for more: the yes is to that one.
  'plugins.allow': { args: z.tuple([id, z.array(z.string().max(220)).max(40), z.boolean().optional()]) },
  // Your switch for its new versions.
  'plugins.setUpdates': { args: z.tuple([id, z.boolean()]) },
  'plugins.turnOff': { args: z.tuple([id]) },
  // Read its folder again → how it is now.
  'plugins.reload': { args: z.tuple([id]) },
  // `true`: what it kept goes too.
  'plugins.remove': { args: z.tuple([id, z.boolean().optional()]) },
  // How much it keeps, and under which names → { bytes, keys }.
  'plugins.kept': { args: z.tuple([id]) },
  // All it kept goes, and it starts from nothing.
  'plugins.clear': { args: z.tuple([id]) },
  // Every plugin off for now, or back.
  'plugins.pause': { args: z.tuple([z.boolean()]) },
  // Its style sheets for the window, as one text.
  'plugins.styles': { args: z.tuple([id]) },
  // A program of its (for a project) → its page's address, once it answers.
  'plugins.startProgram': { args: z.tuple([id, name, project.optional()]) },
  'plugins.stopProgram': { args: z.tuple([id, name, project.optional()]) },
  // A chat it starts (in a project, or in none) or writes in, as the plugin and never as you → the chat's id.
  'plugins.say': { args: z.tuple([id, z.object({ chat: z.string().min(1).max(200).optional(), project: project.optional() }).strict(), z.string().trim().min(1).max(20_000)]) },
  // What a project lacks for a screen (its `setup`) → paths.
  'plugins.missing': { args: z.tuple([id, name, project]) },
  // What it keeps: all of it, and one key (null takes it off).
  'plugins.stored': { args: z.tuple([id]) },
  // No value (null): the key goes.
  'plugins.store': { args: z.tuple([id, z.string().min(1).max(200), json.nullish()]) },
  // A file you dropped on one of its pages (its path comes from the app) → { name, type, base64 }.
  'plugins.dropped': { args: z.tuple([where]) },
  // Its data for a project's team (plugins/team/calls.ts says which calls, and checks each one's arguments): which project
  // (null: none), the call, its arguments, and who asks (that one doesn't hear its own change).
  'plugins.team': { args: z.tuple([id, project.nullish(), z.string().min(1).max(40), z.array(json).max(4), z.string().max(80).optional()]) },
  // You say whether it shares its data for a project with the team there.
  'plugins.share': { args: z.tuple([id, project, z.boolean()]) },
  // Its notifications, off or on.
  'plugins.mute': { args: z.tuple([id, z.boolean()]) },
  // A plugin teammates use on a project: ask one of them for it → their name. Or put that away.
  'plugins.askFor': { args: z.tuple([id, project]) },
  'plugins.notNow': { args: z.tuple([id, project]) },
  // A teammate asked for one of yours: send it (true), or not.
  'plugins.answerAsk': { args: z.tuple([z.string().min(1).max(40), z.boolean()]) },
  // Something went wrong in it, seen by the window.
  'plugins.note': { args: z.tuple([id, z.string().max(200), z.string().max(4000)]) },
  // The window didn't come up with its mod: off, and why.
  'plugins.modFailed': { args: z.tuple([id, z.string().max(1000)]) },
  // Its state, problems and what its programs printed.
  'plugins.report': { args: z.tuple([id]) },
} as const;
