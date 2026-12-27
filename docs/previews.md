# Live previews (experimental)

Your agent can show a component or a web page it built drawn live in its answer, and you can
change its props beside it. It's Beluga's first experimental feature: off until you turn it on in
**Settings › Advanced › Experimental**, which explains what it changes and what it costs this computer. The
list of experiments is `src/shared/experiments.ts`; turning one on saves its id in
`settings.experiments`.

## Off costs nothing

With the experiment off, Beluga only knows it exists:

- The daemon loads none of it. `src/preview/off.ts` (a way to close previews) is all it always
  has; the previews themselves (`manager.ts`, esbuild, the server) load with the first preview
  opened. `preview.open` and `preview.snapshot` refuse.
- Your agent is told nothing (`src/agent/preview-prompt.ts` is added only while it's on).
- The window loads none of it: the block, its controls and the props reader are loaded the first
  time a preview shows (`Markdown.tsx`, `component-preview.tsx`). Files reads a file for components
  only while it's on.
- Turning it off closes every preview at once (`Session.setPrefs`).

On, nothing is held while nothing shows: a preview no frame has shown for two minutes is let go
(its build, its watcher); with none left, the server closes, esbuild's helper and the compiler
processes stop. A frame far off screen, or while you've been away from Beluga for two minutes, is
unloaded, and draws again, with the same props, on the way back. A frame's tools (below) load the
first time one is used. A chat holding a preview while it's off loads only a small notice
(`PreviewNotice.tsx`).

## What your agent writes

A fenced block whose first line says what to draw (`src/shared/preview/ref.ts`):

````
```beluga-preview
src/components/PriceCard.tsx
export: PriceCard
props: {"plan": "pro"}
css: src/index.css
wrap: src/test/Providers.tsx
```
````

- A component file in the worktree: React (`.tsx`, `.jsx`, its default export or `export:`), Vue
  (`.vue`) or Svelte (`.svelte`); an `.html` file (with the files next to it); or a page on this
  computer's own dev server (`http://localhost:5173/…` or `127.0.0.1`; never the open web).
  With no `export:`, the default export is drawn, else the one named like the file (`tooltip.tsx`
  draws `Tooltip`, not `TooltipContent`), else the first.
- `props:` are the ones that matter; the rest are filled in from the component's types.
- `in:` names the worktree it's of, when it isn't the conversation's own (a chat's thread, one Your
  Mac started): its first line is then a path in that worktree.
- `css:` bundles a stylesheet; `wrap:` names a wrapper other than the project's own (below);
  `size: phone|tablet|desktop` sets the width it's drawn at.
- `scene:` ends the keys. What follows is a small React module whose default export is drawn in
  the component's place, its imports resolved from the file's folder: the component in use, with
  state, with the parts it's made of (a Tooltip with its Trigger and Content), several states side
  by side, or inside a provider with sample values. It lives in the message only; nothing is
  written to the worktree (`bundle.ts` scenePlugin serves it from memory). Its title is "Hero in
  use". The phone says it in words and never gets its code.

````
```beluga-preview
src/components/Hero.tsx
note: Click Start free to count
scene:
import { useState } from 'react';
import Hero from './Hero';
export default function Scene() {
  const [n, setN] = useState(0);
  return <Hero title={`Started ${n} times`} onStart={() => setN(n + 1)} />;
}
```
````

## A picture, or live: the agent's choice, never yours

**Where:** everywhere your own agent works, all the same: a project's worktrees, its main
folder's chat and its other chats, a chat of yours that isn't tied to a project (which works in
worktrees through its threads), and Your Mac. A block of a worktree other than the conversation's
own names it on a line `in: <a thread's id or a worktree's name>` (`shared/preview/where.ts`
finds it, by id, name or branch, or a project's main folder by the project's name, only among this
Mac's projects); the window and the check both draw it from there, and its pictures live in that
worktree's `.beluga/scratch/previews`. One the chat can't find says so in a quiet card. Not the
Pod chat, a friend's worktree, or your conversations with friends. A main folder's chat keeps
its pictures in the project's own `.beluga/scratch/previews`, as its preview pictures always have.

There are no modes to pick. Your agent shows UI only when its look matters (UI it built or changed
visibly, or UI you ask to see), at most two an answer, never for a copy edit or an invisible change,
and the cheapest way that does the job. It checks first (`mcp__beluga_preview__check_preview`): the
check draws it off screen in a second or two, with no dev server or browser, and counts what in it
can be used. Nothing to use, or only its look matters (a card, a layout, a page): the agent shows
the check's **picture** as a plain image in its answer (no block). Using it is the point (a form, a
menu, tabs, a toggle): it shows the **block**, live. Its own screenshot is only for what a preview
can't draw (a native app, a running app's state). After a picture of something usable it may offer
it live in a few words.

A block itself is one thing: it appears at once as its **last picture** (the check's, or the last
drawing's), at its own size, then turns live behind it and crossfades when the live drawing is
there, with nothing to click. One from an earlier turn rests as its picture (nothing built) until
you point at it a moment or click it; then it turns live the same way, and stays live when it
scrolls back. A picture the check keeps for an answer is named for its density (`card@2x.png`), and
the chat shows an `@2x` or `@3x` picture at its own size, as macOS names Retina pictures (your own
screenshots too). A small part's picture is cropped to the part.

Measured on this Mac's projects: a live preview takes about one to two seconds to build and draw
(more for a big app's first Tailwind build); a picture is there at once; a screenshot from a
browser needs the app running and signed in, and often can't show a page that needs data.

**How it sits** (`preview-model.ts` `fitOf`, with Width on Auto): a small part (under 60% of the
chat's width and 280 points tall) is centred at its own size; a page (a route's page or layout, a
`…Page`, `…Screen`, `…View`) or a layout wider than the chat is drawn at a desktop's width
(1280) and shown smaller; the rest fills the chat's width. Taller than 560 points, the bottom fades
out with **Show All** (920, then it scrolls inside). A picture is shown at its own size and the
screen's density (it was taken at it, so it's sharp), centred, no wider than the chat. The frame
reports its natural width, its overflow and what can be used in it (`size`), and centres a small
part when the chat asks (`layout`).

## Checked before it's shown

Your agent checks each block before it writes it (`mcp__beluga_preview__check_preview`,
`src/agent/preview-tools.ts`, only with the experiment on, in your own runs): Beluga builds it
(`src/preview/check.ts`), then asks the Mac window to draw it off screen (its `drawPreview`
capability, `packages/mac/src/components/preview/draw-check.ts`: the chat's own frame, clipped
out of sight, taken away after; only a preview of this computer's own preview server, and never
asked by one of your other computers). The agent hears whether it drew, how tall, why not (in the
words the chat would show, with the details), and where its picture is
(`.beluga/scratch/previews/check-<name>.png`), which it reads to see it looks right. It shows the
block once it drew; else it fixes it and checks again, or shows a screenshot as before and says
why. With no window open, the check says it builds and that the rest isn't known.

## Props from types, without a model

`src/shared/preview/props.ts` reads the component file itself: a small parser of declarations
(never a component's body) that follows the props type through interfaces, type aliases, inline
objects, `React.FC<P>`, `forwardRef<R, P>`, class components, `Pick`, `Omit`, `Partial`,
`Record`, unions and tuples, and reads class-variance-authority variants (shadcn's
`VariantProps<typeof buttonVariants>`) as choices with their defaults. In the daemon it follows
types into the project's other files (relative imports, tsconfig path aliases, re-exports and
`export *`, up to four files; `src/preview/project.ts` reads them, inside the worktree only). It
keeps the defaults a component destructures and each prop's doc comment (the control's tooltip).

`src/shared/preview/sfc.ts` reads Vue's `defineProps<…>()`, `withDefaults`, runtime props (and the
Options API's), and `defineEmits` (each event a callback prop: `select` is `onSelect`); Svelte 5's
`$props()` and Svelte 4's `export let`. It turns them into a signature the same reader knows.

A type a Zod schema gives (`z.infer<typeof ProjectSchema>`, `z.input`, `z.output`) is read from
the schema's declaration, never run (`src/shared/preview/zod.ts`): objects, primitives, enums,
literals, unions, arrays, records, tuples, `z.lazy`, `z.preprocess`, references to other schemas,
and `.optional()`, `.nullable()`, `.default(v)`, `.extend()`, `.merge()`, `.pick()`, `.omit()`,
`.partial()`, `.array()`, `.pipe()`. `keyof typeof STATUS` is the keys of that const object, so
`STATUS[status]` finds one; `(typeof STATUSES)[number]` is one of that const array's values; a
`Set` or `Map` is a real, empty one in the frame. Types are followed through up to eight files.

`src/shared/preview/samples.ts` fills them: a `title` gets a title, an `email` an address,
`members: User[]` three people with faces, `number[][]` a 2×3 grid, a callback a stub that reports
when it fires. The same component always gets the same values. Sample pictures are short names
(`picture/1-LP.svg`) the preview's server draws. What would trip a component up is left alone:
`className`, `style`, `id` and the like stay empty; a `defaultValue` or `defaultOpen` is the
component's own; a `value` it can keep itself (beside an `onValueChange` or a `defaultValue`) is
left to it; each item of a list gets its own `value`. A prop typed `ReactElement` or
`JSX.Element` (a trigger to clone, an icon) is text in its control and an element in the frame.

## It looks as in the app

`src/preview/app.ts`: a component draws with what its app puts around every screen, so it isn't
bare HTML.

- **The app** is the nearest folder above the component with a `package.json`, inside the
  worktree: a monorepo's `web/` or `apps/site/`, or the worktree itself. Its packages, Tailwind,
  tsconfig aliases (for the props reader), `preview-wrapper.tsx` and Storybook are found there
  first, then at the worktree's root.
- **Its shell** is read from its entry, never guessed: a Next root layout (`app/layout.tsx`,
  `src/app/layout.tsx`) or `pages/_app`, a Vite `index.html` and the script it starts, or
  `src/main`. From there come the stylesheets it imports for their effect (never a CSS module),
  its fonts (`next/font` and `geist` calls, run in the preview so their CSS variables are set),
  and the classes on its `<html>` and `<body>` that colour and set text (`bg-app font-sans
  text-fg`; never layout or size). With no entry, a Tailwind stylesheet where apps keep it.
- **A shared package** with no shell of its own (a design system in `packages/ui`) borrows the
  shell of the worktree's app that depends on it, so its parts draw styled.
- The shell is one module the entry imports first (`beluga-app-shell`), so the component's own
  CSS comes after the app's, as in the app.
- What an app does to its whole page (a fixed height, hidden overflow, a grid on `body`) is undone
  in the frame, so the preview stays measurable.

## How it's built

`src/preview/bundle.ts`: esbuild builds the component with the project's own packages (React's
production build, an IIFE and its CSS, in memory; the context is kept, so a change rebuilds in
milliseconds), through `src/preview/plugins.ts`, `next.ts`, `vite.ts` and `providers.ts`:

- A fence first: the build reads only the worktree's files and installed packages, never a
  secret, so a component's imports can't reach the rest of the disk.
- The project's own compilers (Tailwind, Vue, Svelte) run the project's code (a Tailwind config, a
  plugin), so never in the daemon: `src/preview/compilers.ts` runs them in a process per worktree
  started with Node's permission model (`compile-child.ts`). It reads only the worktree and the
  node_modules folders from it up, can't write, start a program or open workers, and exits a
  minute after its last job.
- **Tailwind**: a stylesheet where Tailwind is set up (v4's `@import "tailwindcss"`, v3's
  `@tailwind`; a comment quoting one doesn't count) is built with the app's own Tailwind (v4's
  compiler and scanner, scanning from the app's folder as its own build does, URLs of the
  stylesheets it inlines rewritten; v3 through PostCSS with its config). Found through the app's
  `@tailwindcss/postcss` or `@tailwindcss/vite` even when pnpm hides it.
- **Next.js** (`next.ts`): `next/image`, `next/link` (and `useLinkStatus`), `next/navigation`,
  `next/router`, `next/head`, `next/script`, `next/form`, `next/dynamic`, `next/config` and
  `next/error` have small stand-ins, so a Next component draws on its own; following a link or a
  router push shows as an event. `next/font/local` (and `geist`) loads the font files it names
  (data URLs) as `@font-face`; `next/font/google` sets its variable to the family by name (drawn
  when this Mac has it). Server modules a shared file imports (`next/headers`, `next/cache`,
  `next/server`, `server-only`) are quiet stand-ins.
- **Public env values**: `process.env.NEXT_PUBLIC_*`, `import.meta.env.VITE_*` and their kin
  (`EXPO_PUBLIC_`, `PUBLIC_`, `REACT_APP_`), and every other `process.env` name, in the project's
  own files are placeholders by name (an address, a key, a word), so a client made from them is
  made; it reaches nothing, since the frame connects nowhere. No `.env` file is ever read.
- **Vite** (`vite.ts`): `import.meta.env` is a production build's (`MODE`, `DEV`, `PROD`,
  `BASE_URL`; never values from `.env` files), `import.meta.glob` finds its files in the worktree
  (eager or not, `import:` and `query:`), `?url` is a data URL, `?raw` and `?inline` text, and
  `new URL('./x.png', import.meta.url)` the file.
- **Providers** (`providers.ts`): what the first build put together says which library providers
  the component needs, and it's built once more inside them: a `MemoryRouter` (react-router),
  a query client (React Query, no retries), Radix's tooltip provider, a form (react-hook-form),
  Mantine's, an `IntlProvider`, next-intl's, a signed-in next-auth session, Apollo's mocked
  client, react-native-safe-area-context's `SafeAreaProvider` (a phone's insets, set at once). Never one the project's own files already render (a component with its own router).
  The project's wrapper sits inside them, so its providers win.
- **The app's own providers** (`own-providers.ts`): a hook of the app that throws without its
  provider (`useProject outside ProjectProvider`, `useBuilder must be used within a
  BuilderProvider`) names one it needs. Beluga finds where it's defined (in what was built, else
  the app's source), fills its props from its types as a component's are (a `Project` from its
  Zod schema, say), and wraps the component in it; a provider that uses another's hook sits inside
  that one. Never one the project's own files render already. It settles in up to three builds
  (a provider's own code may need another).
- **React Native** (Expo and the like): when `react-native-web` is installed for the component, it
  is built as the app's web build would be. `react-native` is react-native-web, with do-nothing
  stand-ins for native-only names like `TurboModuleRegistry` and `codegenNativeComponent`. A
  package's `.web.js` file wins over its `.ios.js` and `.android.js` ones. React Native's own
  internals (`react-native/Libraries/…`, Flow source) are empty modules.
  `expo-router` is a stand-in (`expo-router.ts`): one screen drawn alone has no route tree, so
  router moves show as events, the screen's own `[segments]` read `sample`, `useFocusEffect` runs
  once, and `Stack.Screen` and `Tabs` draw nothing.
- **Ink** (terminal UIs, `ink.ts`): `ink` is plain elements in a dark terminal frame (`Box` is a
  flex box in character cells, `Text` coloured), and its hooks do nothing. A CLI project has no
  react-dom, so Beluga's own is used when it is the project's React's major and minor, with the
  project's `react`.
- **Browser stand-ins, for every preview**: a Node built-in a package imports (`events`, `crypto`)
  is the installed polyfill when there is one, otherwise a small stand-in (`events` is a working
  EventEmitter, `util` has `deprecate`, `inherits`, `format` and `promisify`, `path` is POSIX's,
  `fs` and `fs/promises` find nothing, the others are empty). A free `Buffer` is the `buffer` package or a small one, only in a build
  that uses it. A file in a build step's output (`dist/`, `build/`, `out/`, `generated/`) that
  hasn't been made yet is an empty module, and a picture or font a stylesheet names that isn't
  there is left out, so the component draws anyway.
- **Whole pages, server components** (`server-components.ts`): a Next page or layout, and any
  async component inside it at any depth, draws. The project's own files get a JSX runtime that
  hands an async component to the frame, which draws it with React's `use()` inside the preview's
  Suspense (its answer kept per props, so it's asked once).
- **Server data, mocked** (`server-mock.ts`): the clients apps load data with (`pg`, `postgres`,
  Drizzle, Prisma, Supabase, Neon, Redis, Mongo, ClickHouse, Stripe, mail, AWS and Google SDKs,
  OpenAI and Anthropic, bcrypt, jsonwebtoken) are one stand-in each: every name, call and chain is
  accepted, and awaiting one answers as that client would (Supabase's `{ data, error }` and a
  signed-in user, Prisma's records and counts, Drizzle's and pg's rows) with sample records filled
  by field name (`email`, `created_at`, `owner.name`, a list of `comments`). A client made or
  connected isn't an answer (awaiting it gives it back, as a real one). A package with a native
  addon (a `.node` file, or a napi-rs loader) is mocked the same way, and so is a Node built-in
  with no stand-in of its own (`net`, `http`, `zlib`). Every `process.env` name in the project's
  own files is a placeholder (never read), and Node's `Buffer` is there for code that names it, as
  Next gives it. WebAssembly may run (`wasm-unsafe-eval`). An app may still choose its own
  "nothing set up yet" state from its config: that's what it would draw without a database.
- **Server code** that still can't run says so ("SetupGuide reaches server code (pg)"), and your
  agent is told to show it with a scene. A component that waits
  (`lazy`, `use()`, a suspending query) draws inside `Suspense`; `process` has the parts packages
  call in a browser (`cwd`, `nextTick`, `platform`), and `fs` finds nothing (never a crash). An
  async component is known before it's drawn.
- **Vue and Svelte**: compiled with the project's own `vue/compiler-sfc` and `svelte/compiler`
  (each file's CSS in one `<style>`, replaced by a new build). Svelte 5 components draw inside a
  small host whose props are state, so a new prop changes them in place.
- **SvelteKit** (`src/preview/sveltekit.ts`): `$lib` is the Kit app's `src/lib` (from the nearest
  `svelte.config.*`, so a monorepo's `apps/web` too), and `$app/environment`, `$app/navigation`,
  `$app/state`, `$app/stores`, `$app/paths`, `$app/forms` and `$env/*/public` have small
  stand-ins (public env values are empty; no `.env` is read). A `goto` shows as an event, as a
  Next link does. `$env/*/private` and `$app/server` are the server's: the build says so.
- **The app's own providers**: React components draw inside the app's `preview-wrapper.tsx` (in
  the app's folder or its `src/`, then the worktree's root or `.beluga/`; or `wrap:`), which
  default-exports a component wrapping `{children}` in what the app makes itself (its store,
  auth, theme) with sample values, and inside Storybook's decorators when the project has
  `.storybook/preview.*`. A component that throws for a missing provider reads as "Card needs to
  sit inside ThemeProvider", and its button asks your agent to write the wrapper (or a scene, for
  a part that needs its parent); the preview draws itself once it's there. Beluga's own Mac app
  has one (`packages/mac/src/preview-wrapper.tsx`: its context with a client that has no daemon
  behind it), so every part of the window can be previewed.

## How it's drawn

- Pictures are written only into `.beluga/scratch/previews`, never through a link, and only PNGs.
- `src/preview/server.ts`: a server of its own on `127.0.0.1` (port 47791 when free, so what a
  component keeps in the browser stays under one address and is cleared as each preview loads),
  serving nothing but previews, each under `/p/<id>/` (an id nobody can guess), framed only by
  Beluga (`frame-ancestors`), under a loopback host name only. A component's page loads and
  connects only to that server, so nothing in it can be sent off this computer; workers may run.
  A page says where it is only to this server (`referrer-policy: same-origin`), so `/logo.svg` it
  asks for, as an app asks its own server, is found in its app's `public/` folder (inside the
  worktree, never a dot-folder or a secret).
- `src/preview/runtime.ts`: draws the component in an error boundary with the props the chat sends
  (`postMessage`, to and from the window that framed it only), reports its height (menus and
  dialogs it opens included), the callbacks that fired and failures, and swaps a new build in when
  the file changes, keeping the props. A failure after it has drawn (a fetch with no server
  behind it) shows under the frame as an event, and the drawing stays.
- `src/preview/tools.ts`, loaded the first time it's used: **pinned states** (every `:hover`,
  `:focus` or `:active` rule copied as a class put on what's drawn), an **accessibility check** (no
  description on a picture, no name on a button or link, no label on a field, low contrast,
  skipped headings, each in plain words, found on the page with a click) and a **picture** (the
  drawing written out as SVG, then PNG).
- `src/preview/manager.ts`: builds each preview once (two places opening it at once share the
  build), watches the files it read, and lets go as above.

The window's policy (`tauri.conf.json`) allows frames from `127.0.0.1` and `localhost` only.

## In the window

`packages/mac/src/components/preview/`: the block builds only once it scrolls into view and only
for your own agent's answers (a friend's names it, and runs nothing). Its height follows the
component smoothly; a page is shown at the width picked, scaled down.

- **Props** opens a control per prop (choices, switches, numbers, text, colours, pictures, dates,
  a grid for a matrix, a small table for a list of objects, JSON for the rest); each change
  redraws at once without a rebuild. What you change is kept (`kept-props.ts`, the newest 100
  previews) and comes back after a restart. **Every _variant_** draws it once per choice.
- A file with several components: the title picks one, or **All Components**, each with its own
  samples.
- **•••**: Width (Fit, Phone, Tablet, Desktop), Canvas (Light, Dark: the color scheme, Tailwind's
  `dark` class and `data-theme` too), Pin State, Check Accessibility, Save as Picture (a PNG in
  the worktree's `.beluga/scratch/previews`), Use These Props (asks your agent to make them its
  defaults), Copy Props as JSON, Reset Props.
- What a callback did shows under the frame.

**A long chat stays light.** The conversation is virtualized, so far-off messages aren't drawn at
all. A preview in one of the last two turns turns live by itself; one from an earlier turn rests:
it runs nothing (no build, no frame) and shows its last picture at its last height until you point
at it (`preview-memory.ts`, `PreviewView`). Each drawing's picture is kept once it rests, in
memory for the session and in the worktree's `.beluga/scratch/previews` for the next time
(a scene's in memory only). A block that was live stays live while it's on screen, and one that
scrolls back into view takes its remembered height at once, so nothing jumps.

When it can't draw, it says why in plain words (`src/preview/problems.ts`): the packages aren't
installed, a package or file is missing, the file doesn't read right around a line, nothing answers
at the dev server's address, it needs a provider. The bundler's own words never show; **Ask Agent
to Fix** puts them in your reply. Problems that may clear up by themselves (a save, a server
starting, a wrapper written) are looked at again every few seconds while the preview is on screen.

In Files, a `.tsx`, `.jsx`, `.vue` or `.svelte` file of your own worktree that holds a component
gets **Preview** beside **Source**.

## The phone

Previews run code, and only on the Mac. The phone shows a preview's newest picture where the Mac
drew one: each drawing's picture is kept in the worktree's `.beluga/scratch/previews` once it
rests (`companion/views.ts` withPictures); otherwise a line, "A live preview of PriceCard.tsx, on
your Mac." A scene is always that line: its code never goes to the phone. `preview.open` and `preview.snapshot` are `mac` in
`src/companion/coverage.ts`.

## Not yet

SwiftUI (that needs Xcode's previews), wrappers for Vue and Svelte, and previews from a paired
computer elsewhere (the frame loads from this computer's loopback; noted on BLG-767).
