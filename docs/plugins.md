# Plugins

A plugin changes Beluga: how it looks, what is in the sidebar, and what pages it has. It is one folder with a file called `beluga-plugin.json`. There is no build step and nothing to publish. You can send the folder to someone as a zip.

- [Make your first plugin](#make-your-first-plugin)
- [Change it and reload](#change-it-and-reload)
- [What a plugin can change](#what-a-plugin-can-change)
- [The manifest](#the-manifest)
- [Styles](#styles)
- [The sidebar](#the-sidebar)
- [Pages and the page API](#pages-and-the-page-api)
- [Beluga's own parts in your page](#belugas-own-parts-in-your-page)
- [What a plugin keeps](#what-a-plugin-keeps)
- [Programs](#programs)
- [Work with Beluga from a program](#work-with-beluga-from-a-program)
- [Mods: change anything](#mods-change-anything)
- [Share a plugin](#share-a-plugin)
- [Updates](#updates)
- [Trust, and what Beluga asks](#trust-and-what-beluga-asks)
- [When something breaks](#when-something-breaks)
- [Examples](#examples)
- [How it works inside](#how-it-works-inside)

## Make your first plugin

1. Choose **⌘K › Make a Plugin…**, or **Settings › Plugins › Make a Plugin…**.
2. Say what Beluga should do for you.
3. Answer **Who is it for?**

| Your answer | What happens |
| --- | --- |
| **Only Me** | Beluga makes a plugin and turns it on. Your agent builds it in a chat beside the new page, while you watch. |
| **Everyone** | Your words open as an issue on GitHub. Read it there, then send it. If you can build it yourself, open a pull request: [Development](../README.md#development) says how to run Beluga from its source. |

Beluga asks because a good idea for everyone belongs in Beluga itself: then all people have it, and it is kept up with each version. A plugin is for what only you need.

You can also ask your agent in any chat: "Make me a Beluga plugin that shows my open pull requests." It asks you the same question.

A plugin made here is in `~/Beluga/plugins`, in a folder of its own. The folder has an `AGENTS.md` with the API on one page, for an agent in any other tool.

By hand, the smallest plugin is this one file, `beluga-plugin.json`, in a folder that you add in Settings:

```json
{ "id": "my-plugin", "name": "My Plugin" }
```

## Change it and reload

**With your agent.** Click the wand in the toolbar of the plugin's page, or **Change…** in Settings › Plugins. A chat opens beside the page. Say what to change: your agent changes the files and reloads the plugin, and you see it at once. Each plugin has one such chat, so it remembers what you decided. When something went wrong in the plugin, the chat says so and has an **Ask to Fix** button.

A plugin from a zip, and the example, are not yours to change: an update would undo it. **Make My Copy** gives you one that is, with what it keeps.

**By hand.** Beluga reads the folder where it is. After you change a file, reload the plugin in one of these ways:

- **Settings › Plugins › ••• › Reload**, or **⌘K › Reload Plugins**.
- Ask your agent: "Reload my plugin." It uses `plugin_reload`, and it sees what went wrong.
- In a terminal: `beluga plugins reload my-plugin`.

| What you changed | What a reload does |
| --- | --- |
| Pages, styles, the manifest, icons | Swaps them in the open window. |
| A program | Stops it. It starts again when a page needs it. |
| A mod | Undoes the old one and starts the new one, with no restart. |
| A mod with `"modReloadsWindow": true` | Reloads the window. Your agents and terminals keep running. |
| A new permission, program, mod or network address | The plugin waits until you say yes to it. |

No change to a plugin needs a restart of Beluga.

## What a plugin can change

| You want to | Use |
| --- | --- |
| Change colours, fonts, spacing | [Styles](#styles) |
| Add, replace, hide, rename or order Chats, Work, Pod and Files | [The sidebar](#the-sidebar) |
| Say where your place is: the bottom bar, a row of its own, or the sidebar | [`at`](#where-a-place-is) |
| Make the bar of places scroll, or open on hover | `sidebar.bar` |
| Add a part to an existing sidebar | `sidebar.sections` |
| Add a page | [Screens](#pages-and-the-page-api) |
| Use Beluga's real chat, toolbar, menus and dialogs | [Beluga's own parts](#belugas-own-parts-in-your-page) |
| Show an app of your own that has a local server | [Programs](#programs) |
| Add to ⌘K | `commands` |
| Keep things: notes, settings, a history | [`beluga.storage`](#what-a-plugin-keeps) |
| Save a file, copy, take a dropped file, or write down speech | [Files, copy and dictation](#files-copy-and-dictation) |
| Work with several people on the same data | [Work with a team](#work-with-a-team) |
| Send a notification | [Notifications](#notifications) |
| Do something in the background, show a count | `background` |
| Change anything else | [A mod](#mods-change-anything) |

## The manifest

Only `id` and `name` are required. Every path is inside the plugin's folder.

| Field | What it is |
| --- | --- |
| `id` | Lowercase letters, digits and `-`. It never changes: what the plugin keeps is under it. |
| `name`, `version`, `description`, `author`, `homepage` | What Settings shows. |
| `icon` | A picture, best an SVG. |
| `api` | The plugin API it is written for. Now `1`. |
| `permissions` | `read`, `chats`, `team`, `notify`, `beluga`. See [permissions](#permissions). |
| `network` | The addresses its pages may reach, such as `"https://api.example.com"`. None: no network. |
| `styles` | CSS files for the window. |
| `sidebar` | See [the sidebar](#the-sidebar). |
| `screens` | Its pages. See [screens](#screens). |
| `commands` | For ⌘K: `id`, `title`, and `hint`, `icon`, `screen`. One with a `screen` opens it, and that screen's page gets the `command` event. One with no `screen` goes to all your pages and your mod. |
| `background` | A page that nobody sees. It runs while the plugin is on. |
| `programs` | See [programs](#programs). |
| `mod`, `modReloadsWindow` | See [mods](#mods-change-anything). |

A mistake in the manifest shows in Settings › Plugins, with the field and the reason. Nothing of the plugin runs until it is fixed.

## Styles

Your CSS is added to the Beluga window after its own. Most of the look is in a few variables:

```css
:root[data-theme='light'] {
  --accent: #2f7d6b;
}
:root[data-theme='dark'] {
  --accent: #6cc3ad;
  --bg: #16191c;
}
```

| Variables | For |
| --- | --- |
| `--accent`, `--on-accent` | Your colour, and words on it |
| `--bg`, `--bg-raised`, `--bg-sunken`, `--bg-hover`, `--bg-selected` | Backgrounds |
| `--bg-sidebar`, `--bg-sidebar-solid` | The sidebar |
| `--text`, `--text-2`, `--text-3` | Words, from strong to quiet |
| `--hairline`, `--hairline-strong` | Lines |
| `--ok`, `--warn`, `--error`, `--info` | States |
| `--radius`, `--radius-s`, `--radius-l` | Corners |
| `--font`, `--font-mono` | Fonts |

All of them are in `packages/mac/src/styles/tokens.css`.

To style one part, use a hook that stays the same between versions: `[aria-label="Sidebar"]`, `[data-place="files"]` (a place in the bar), `[data-region="center"]`, `[data-plugin="my-plugin"]` (your own parts). Class names in Beluga change with each version.

Pictures and fonts must be files in the plugin. Beluga leaves out `@import` and each `url()` that goes elsewhere, and says so in the plugin's problems. It also leaves out a rule with a backslash, except in a string of character codes such as `"\201C"`.

## The sidebar

```json
"sidebar": {
  "bar": "scroll",
  "places": [
    { "id": "board", "label": "Board", "icon": "icon.svg", "hint": "My board", "screen": "main" }
  ],
  "sections": [
    { "id": "today", "title": "Today", "page": "ui/today.html", "in": "chats", "at": "top", "height": 80 }
  ],
  "hide": ["sentinel"],
  "rename": { "work": "Tasks" },
  "order": ["chats", "board", "work", "files"]
}
```

Beluga's own places are called `chats`, `work`, `sentinel` (Pod) and `files`.

- **`bar`**: `fit` puts the places side by side. `scroll` is a row that scrolls sideways. `hover` shows small icons that open up under the pointer. With more than five places the bar scrolls by itself.
- **`places`**: each one is a tile or a row that opens your page. [`at`](#where-a-place-is) says where.
  - `icon` is the name of a Beluga icon (`book`, `task`, `globe`, `sparkles`…; the list is in `packages/mac/src/components/Icon.tsx`) or an SVG file. An SVG is drawn in one colour, as the other icons are.
  - `screen` opens with a click.
  - `list` is a page of yours that fills the sidebar while the place is picked. Without it, Beluga lists the plugin's screens. For a screen that is per project, it lists the projects.
  - `"replaces": "files"` puts the place where Files was.
- **`sections`**: a page of yours inside one of Beluga's sidebars (`in`), at its `top` or `bottom`.
- **`hide`**, **`rename`**, **`order`**: for Beluga's places. A hidden place still opens from ⌘K.

When two plugins say different things, the one you added last wins.

### Where a place is

A place says where it starts out with `at`:

| `at` | Where |
| --- | --- |
| `bar` (or left out) | In the card at the bottom, beside Chats, Work, Pod and Files. |
| `row` | On a second, lower row in the same card, with other plugins. |
| `sidebar` | A row at the top of the sidebar, whatever the sidebar lists. |

`bar` in `sidebar` says how a full row behaves: `fit` (side by side), `scroll`, or `hover` (small icons that open up under the pointer). Leave it out, and a row scrolls once there are too many places.

**The user has the last word.** They can move each plugin, hide it, change the order and choose how a full row behaves: with a right-click on a place, or in **Settings › Plugins**, which shows the result. A hidden place is still in ⌘K.

## Pages and the page API

A page is an HTML file. Beluga adds two things to it: the object `beluga`, and base styles with the user's theme. So a plain `<button>` or `<input>` is Beluga's own to the pixel, and the same variables as in [Styles](#styles) work. A button can have the class `primary`, `danger`, `quiet` or `large`. Your own CSS always wins.

```html
<!doctype html>
<h1></h1>
<ul></ul>
<script type="module">
  const { project } = await beluga.ready;
  document.querySelector('h1').textContent = project?.name ?? 'All projects';

  const { chats } = await beluga.state();
  document.querySelector('ul').append(
    ...chats.map((chat) => {
      const li = document.createElement('li');
      li.textContent = chat.title;
      li.onclick = () => beluga.open({ chat: chat.id });
      return li;
    }),
  );
</script>
```

### Screens

A screen shows in the center of the window.

| Field | What it is |
| --- | --- |
| `id`, `title`, `subtitle` | Its name in the toolbar. |
| `page` or `program` | One of the two: an HTML file, or a [program](#programs) that serves the page. |
| `per` | `computer` (one page), or `project` (the user picks a project). |
| `layout` | `beside` (the sidebar stays), `wide` or `around` (the page has the whole window, as Work has). |
| `setup` | For a page per project: what to do when the project is not ready. |

With `wide` and `around`, only the card with the places stays, in the bottom-left corner. The user picks the project in the toolbar. A `wide` page ends above the card. An `around` page reaches the bottom of the window beside it, and keeps clear of it with two CSS variables: `--corner-w` and `--corner-h`.

A left panel of your own that lines up with the card, as Beluga's sidebar does:

```css
.panel {
  box-sizing: border-box;
  width: var(--corner-w);
  height: 100vh;
  padding-bottom: var(--corner-h);
  background: var(--bg-sidebar-solid);
  border-right: 0.5px solid var(--hairline);
}
.panel button {
  width: 100%;
  height: var(--row);
}
```

Beluga opens a page per project on the project that you had last.

With `setup`, Beluga looks for the files in `missing`. While one is missing, the screen shows your `text` and a `button`. The button starts a chat in that project with your `prompt`, which the user can read first. So a `setup` needs the `chats` permission, and Beluga adds it for you. The page opens by itself when the files are there.

```json
"setup": {
  "missing": ["board/config.json"],
  "text": "This project has no board yet.",
  "button": "Set It Up",
  "prompt": "Make a board in this project. The steps are in ${plugin}/SETUP.md."
}
```

### The `beluga` object

| Call | What it does | Needs |
| --- | --- | --- |
| `await beluga.ready` | The context: `plugin`, `screen`, `project`, `theme`. | |
| `beluga.context` | The same, as it is now. | |
| `beluga.on('context', fn)` | The project or the theme changed. The page is not loaded again. | |
| `beluga.on('command', fn)` | One of your `commands` was picked. `fn` gets its id. | |
| `beluga.on('storage', fn)` | Another page of yours changed what the plugin [keeps](#what-a-plugin-keeps). `fn` gets `{ key }`. | |
| `beluga.shared`, `beluga.team`, `beluga.on('shared' \| 'people' \| 'say' \| 'claims', fn)` | Data and people of the project's team. See [Work with a team](#work-with-a-team). | `team` |
| `beluga.notify(note)`, `beluga.on('open', fn)` | A [notification](#notifications), and the click on it. | `notify` |
| `beluga.toolbar`, `beluga.chat`, `beluga.menu`, `beluga.confirm` | See [Beluga's own parts](#belugas-own-parts-in-your-page). | `chats` for a chat |
| `await beluga.state()` | `{ projects: [{ id, name, root }], chats: [{ id, title, project, kind, working, waiting }] }` | `read` |
| `beluga.on('state', fn)` | The same, each time it changes. | `read` |
| `beluga.open(to)` | `{ screen, project }`, `{ chat }` or `{ place }`. | |
| `beluga.openExternal(url)` | Opens a page in the browser. Beluga asks the user first, unless the address is in `network`. | |
| `beluga.toast(text, tone)` | A short message. `tone`: `info`, `success`, `warn`, `error`. | |
| `beluga.badge(place, count)` | A count on your place's icon. `0` takes it off. | |
| `beluga.resize(height)` | How tall your section is. | |
| `beluga.save(name, contents)` | Saves text or a `Blob` as a file. The user picks the place. See [files, copy and dictation](#files-copy-and-dictation). | a click |
| `beluga.copy(text)` | Copies text. | a click |
| `beluga.dictate(options)` | Beluga writes down what the user says. | a click |
| `beluga.storage.get(key)`, `set(key, value)`, `remove(key)`, `all()` | Keeps JSON on this computer, up to 5 MB for each plugin. | |
| `beluga.chats.start({ project, text })` | Starts a chat. Without `project`, one in no project. | `chats` |
| `beluga.chats.send(chat, text)` | Writes in a chat, in your plugin's name. A slash command is only text here. | `chats` |
| `beluga.program.start(id, project)`, `stop(id, project)` | Starts one of your programs and answers its address. | a program |
| `beluga.call(method, ...args)` | Any action in [`src/ipc/api.ts`](../src/ipc/api.ts), such as `beluga.call('board.create', …)`. | `beluga` |
| `beluga.beforeReload(fn)` | Lets your page say "not now" to an [update](#say-not-now). | |
| `beluga.log(...)` | Writes to the window's console. | |

While the keyboard is in your page, Beluga's shortcuts still work, such as ⌘K. A shortcut of your own wins: call `preventDefault()` for it.

Each call returns a promise. When Beluga refuses one, the error says why.

A page is kept apart from Beluga. It has no `localStorage` and no cookies: use `beluga.storage`. It reaches only its own files and the addresses in `network`. An error in a page goes to the plugin's problems by itself.

### Permissions

| Permission | The user reads |
| --- | --- |
| `read` | See your projects and chats: names, folders and whether an agent works. Not what was said. |
| `chats` | Start chats and write in them. Your agents ask you before they run a command. |
| `team` | Work with a project's team. It sees who is on the team. It shares what it keeps for a project only after you say yes for that project. |
| `notify` | Send you notifications, in the bell and on your phone. You can turn them off. |
| `beluga` | Use everything in Beluga as you. It includes `chats`, not `team` and `notify`. |

Ask for as little as you can. The page API refuses to turn on a plugin, answer an approval or change the user's account, whatever the permissions.

## Beluga's own parts in your page

Your page can use the real parts of Beluga. Beluga draws them in its own window, over or beside your page. So they look and work as they do everywhere else, and they stay up to date with the app.

They work in the page of a screen, not in a sidebar page.

### The chat

```js
const chat = beluga.chat(document.querySelector('aside'), { chat: chatId });
```

This puts Beluga's own chat over that element: the messages, the steps, the questions, the approvals, the queue, and the message box with its model picker. Size and place the element with CSS. It needs at least 260 × 220 pixels.

| Option | What it is |
| --- | --- |
| `chat` | The chat's id. Without it, a new chat, which starts with the user's first message. |
| `project` | Where a new chat starts. Without it, the project of your page. |
| `note` | `{ title, text }`: goes to the agent with each message that the user sends here. The user sees it as a small chip under their words, and can open it. It needs the `beluga` permission. |
| `refs` | Your own codes, such as `["I-12", "T-3"]`. In the chat they are links. |

| Call | What it does |
| --- | --- |
| `chat.update({ … })` | Changes only what you name: another chat, another note. |
| `chat.write(text)` | Puts words in the message box. The user sends them. |
| `chat.focus()` | Moves the keyboard to the message box. It needs the `beluga` permission: a page must not take the words that the user writes elsewhere. |
| `chat.move(element)` | Your page drew itself again: the chat goes over this element. |
| `chat.on('start', fn)` | A new chat began. `fn` gets its id. |
| `chat.on('ref', fn)` | The user clicked one of your codes. `fn` gets it. |
| `chat.close()` | Takes it away. The chat itself stays in Chats. |

When a dialog or a menu of your page is over the chat, the chat goes behind the page. Keep the page transparent there (`background: transparent` on the element and on what is around it), and the chat shows through.

### Tabs, buttons and menus in the toolbar

```js
await beluga.toolbar({
  title: 'My tasks',
  tabs: [
    { id: 'open', label: 'Open', icon: 'inbox', count: 3 },
    { id: 'done', label: 'Done', icon: 'check' },
  ],
  tab: 'open',
  buttons: [
    { id: 'find', label: 'Search', icon: 'search', words: true },
    { id: 'more', label: 'More', icon: 'more', items: [{ id: 'clear', label: 'Remove All…', icon: 'trash', danger: true }] },
  ],
});
beluga.on('toolbar', (id) => console.log(id, 'was clicked'));
```

All parts are optional. `title` is the name of what you show now. It takes the place of the screen's `title`. When the user picks the project in the toolbar, tabs take the place of the title.

Call it again each time something changes, such as the open tab or a count. A click sends you the `id`, also for an item of a menu. In a narrow window the tabs show only their icons.

| Part | Fields |
| --- | --- |
| A tab | `id`, `label`, `icon`, `hint`, `count` |
| A button | `id`, `label`, `icon`, `hint`, `words` (show the label too), `primary`, `active`, `disabled`, `items`. With `words` or `primary` also `count` (how many things wait for the user) and `live` (something works in it). |
| An item | `id`, `label`, `icon`, `hint`, `checked`, `danger`, `disabled`, `separate` (a line above it) |

An `icon` is the name of a Beluga icon.

### A menu and a question

```js
const id = await beluga.menu([{ id: 'copy', label: 'Copy' }, { id: 'remove', label: 'Remove', danger: true }], button);
const yes = await beluga.confirm({ title: 'Remove it?', message: 'You can’t undo this.', confirm: 'Remove', destructive: true });
```

Beluga says under your message which plugin asks. `confirm` answers `false` at once while something else is open in Beluga, or right after a no.

`menu` opens at an element or at `{ x, y }`. It answers the `id`, or `undefined` when the user closed it.

### Files, copy and dictation

These need a click or a key of the user in your page, a moment before. Without one, the call fails.

- **Save a file.** Use `beluga.save('notes.md', text)`. A click on `<a download>` does the same. The answer is `false` when the user closed the panel.
- **Copy.** Use `beluga.copy(text)` or `navigator.clipboard.writeText(text)`.
- **Take a dropped file.** Listen for `drop`, as in a browser. Files from Finder are in `event.dataTransfer.files`: at most 20 files, 12 MB each. Beluga drops no private files, such as `.env`.
- **Dictation.** `beluga.dictate()` writes into the field that the user is in. The user's own talk shortcut does the same with no code. The box listens as Beluga's message box does: strings on its top edge, esc and a check. When the box is not on the screen, Beluga's pill shows it.

To put the words somewhere else, ask for them:

```js
const talk = beluga.dictate({
  onText: (text) => (preview.textContent = text), // the words so far
  onEnd: (text, error) => add(text),              // the words at the end
});
stopButton.onclick = () => talk.stop();           // or talk.cancel()
```

Is your field inside a larger box, with buttons under it? Give that box `data-voice-box`, or name it in `box`. The strings go on that box. Beluga's esc and check stand at its bottom right. While it listens, the box has `data-voice`: hide your own buttons there with `[data-voice] .my-buttons { visibility: hidden }`.

## What a plugin keeps

`beluga.storage` is the memory of a plugin: any JSON, up to 5 MB, on this computer.

```js
await beluga.storage.set('note:1', { text: 'Buy oil', at: Date.now() });
const note = await beluga.storage.get('note:1');
const all = await beluga.storage.all();
await beluga.storage.remove('note:1');
beluga.on('storage', ({ key }) => draw());
```

- **It lasts** over reloads, restarts of Beluga and new versions of the plugin. It is under the plugin's `id`, so never change that.
- **All pages see it.** When one page changes something, the others hear `storage` with the key. No timer is needed.
- **One key for each thing** (`note:1`, `note:2`), not one big value: a change then writes and tells only that.
- **You decide what happens to it.** Settings › Plugins › ••• › **What It Keeps…** shows how much there is, and deletes it. When you remove a plugin, Beluga asks if its data goes too. If you keep it, it is there again when you add the plugin again.
- **Your agent can look at it** with `plugin_data`, so a change to the plugin does not lose what you have.

A program has a folder of its own for files: `${data}` in its `command`.

## Programs

Use a program when your plugin is an app with a local server, or needs Python, Node or another tool.

```json
"programs": [
  {
    "id": "server",
    "command": ["python3", "${plugin}/server.py", "--root", "${project}", "--port", "${port}"],
    "windows": ["python", "${plugin}/server.py", "--root", "${project}", "--port", "${port}"],
    "per": "project",
    "path": "/",
    "needs": "Python 3"
  }
],
"screens": [{ "id": "main", "title": "My App", "program": "server", "per": "project" }]
```

1. The user opens the screen.
2. Beluga starts the command, with a free port.
3. When `path` answers on `http://127.0.0.1:<port>`, Beluga shows the page.
4. Beluga stops the program when the plugin is reloaded or turned off, and when Beluga quits.

| In the command | Is |
| --- | --- |
| `${plugin}` | The plugin's folder |
| `${project}` | The project's folder |
| `${port}` | The port to listen on. It is also in `PORT`. It stays the same between starts while it is free, so your page keeps its `localStorage`. |
| `${data}` | A folder of the plugin's own, to write in |

`busy` is one more field: a path that says whether an [update](#say-not-now) can stop the program now.

No shell reads the command, so `&&`, `|` and `~` do nothing. The program gets a plain environment with the user's `PATH`, and none of their keys. It also has the `beluga` command.

Listen only on `127.0.0.1`. Refuse a `Host` header that is not `127.0.0.1` or `localhost`, or a web page can reach your server.

## Work with Beluga from a program

A program can use Beluga's agents. It gets these variables:

| Variable | What it is |
| --- | --- |
| `BELUGA_MCP_URL`, `BELUGA_MCP_TOKEN` | Beluga's tools over MCP: send the token as `Authorization: Bearer …`. Only with the `chats` or `beluga` permission. |
| `BELUGA_API_URL`, `BELUGA_API_TOKEN` | The [team's data](#from-a-program) over HTTP. Only with the `team` or `notify` permission. |
| `BELUGA_PROJECT`, `BELUGA_PROJECT_NAME` | The project it runs for. The tools reach only this one. |
| `BELUGA_PAGE_JS` | The address of the script that makes `window.beluga`. Put it first in your page: `<script src="…"></script>`. |
| `BELUGA_PLUGIN`, `PORT` | The plugin's id, and the port. |
| `BELUGA_UPDATES` | `1`: Beluga installs the plugin's [updates](#updates). `0`: the user turned them off. In both cases, do not update yourself. Not set: the user never used the switch, or Beluga can't update the folder. An updater of your own can go on. |

The tools are the ones that [external agents](external-agents.md) have: start a chat or a worktree, send a message, read an answer, create a task, merge. The user does not set up a server and gives no pairing code. To turn the plugin on was the yes.

- With `beluga`, the program works as you: chats and merges start with no card. What asks each time still asks, such as a delete.
- With only `chats`, its agents ask the user before they run a command.
- Each chat says which plugin started it, and has a button that opens the plugin.
- The token ends when the plugin is reloaded or turned off. When you turn it off, its agents stop too.

### Hear what happens

Call the tool `beluga_watch`. It waits until a task or a chat of the project changes, then says which one. So a program needs no timer that reads the lists again.

1. Call it with `{}`. The answer has a `cursor`.
2. Call it again with `{"cursor": …, "timeoutMs": 60000}`. It answers within a moment of a change, or after that time with no events. Give your HTTP request more time than `timeoutMs`, which can be 120000 at most.
3. Use the `cursor` of each answer in the next call. A change between two calls is in the next answer.

| Event | What it has |
| --- | --- |
| `task` | `key`, `project`, `status`, `updatedAt`. The status `gone` says that it left. |
| `chat` | `chat`, `project`, `state`, `lastAt`. The state is `working`, `waiting` (for the user), `idle`, `archived` or `gone`. |

An event never has what was said. Read that with `beluga_chat_read`. With `"reset": true`, Beluga does not know your cursor: read the lists again and go on with the new one. [External agents](external-agents.md) has more on each tool.

A page has [`beluga.on('state', fn)`](#pages-and-the-page-api) for this, and a mod has `beluga.useApp`.

### Send more than the user's words

To send the agent more than the user's words, give `beluga_chat_send` or `beluga_chat_launch` a `note`. It is the same as the `note` of [`beluga.chat`](#the-chat): Beluga shows it as a small chip under the message, and the user can open it. It needs the `beluga` permission: without it, the call answers `level_denied` and sends nothing.

```json
{ "chat": "…", "message": "Which sections talk about the keeper?", "note": { "title": "Open on the board", "text": "The user has card I-01 open." } }
```

A Beluga that knows `note` has `messageNote` in the `features` of `beluga_capabilities`. For an older one, end the message with this block:

```text
Which sections talk about the keeper?

<starter-prompts>
<prompt title="Open on the board">
The user has card I-01 open.
</prompt>
</starter-prompts>
```

## Work with a team

A plugin can work for several people at once. Each person has a full copy on their own computer, and Beluga keeps the copies the same. There is no server to run and no account to make.

It uses the project's **team** in Beluga: friends who work on the same project and both said yes to it. Beluga finds them by the GitHub or Plastic repository. For a project with no such repository, right-click it in the sidebar and pick **Team Up With**.

Add `"team"` to `permissions`. The same code works for one person too: then the data stays on that computer until there is a team.

### The user says yes for each project

Nothing goes to teammates, and nothing is taken from them, before the user says yes for that project.

- On a screen with `"per": "project"`, Beluga asks by itself, in a bar over your page. You write no code for it.
- On another page, call `await beluga.team.in(projectId).share()` after a click. Beluga asks. The answer is `true` when it is shared.
- The user can stop in **Settings › Plugins**. Your data stays on each computer.

A program or a page can't say yes for the user.

### Shared data

`beluga.shared` is like `beluga.storage`, but for a project and its team.

```js
await beluga.shared.set('card/12', { title: 'Paint the lighthouse', status: 'todo' });
const card = await beluga.shared.get('card/12');
const cards = await beluga.shared.entries('card/'); // [{ key, value, by: { id, name, me }, at, version }]

beluga.on('shared', async ({ key, by, removed, kept }) => {
  if (!removed) draw(key, await beluga.shared.get(key));
});
```

| Call | What it does |
| --- | --- |
| `get(key)`, `entry(key)` | The value, or the value with who set it last, when, and its `version` |
| `all(prefix)`, `entries(prefix)` | `{ key: value }`, or a list of entries. Without `prefix`, all of them |
| `set(key, value)` | Any JSON |
| `set(key, value, { if: version })` | Only while it is still the version you read. `''`: only when the key isn't there. Otherwise the call fails |
| `remove(key)` | Takes it off for everyone |
| `older(key)` | What lost when two people changed it at the same time, newest first |
| `in(projectId)` | The same calls for another project |

**One key for each thing.** The newest change of a key wins. So give each card, note or section a key of its own: two people who change two cards never meet. When two people change the same key at the same time, the same one wins on every computer. The other one is kept: the event has `kept: true`, and `older(key)` has the value. Show it, so nobody loses work.

**Someone is away.** Your changes wait for them, and theirs come when they are back. Nothing is lost when both worked meanwhile.

**Limits.** 512 KB for a value, 5000 keys and 16 MB for each project. Keep big files in the project itself.

### People

```js
const { me, sharing, people } = await beluga.team.people();
// sharing: 'none' (no team), 'ask', 'on' or 'off'
// people: [{ id, name, online, version, here }]
beluga.on('people', draw);
```

`version` is the version of your plugin that they use on this project. It is not there when they don't use it. Compare it when your data changes shape: write the old shape while someone still has the old version.

### Moments

```js
await beluga.team.here({ card: 'card/12' }); // where the user is; null: nowhere
await beluga.team.say('cursor', { x: 120, y: 80 }); // only for now, never kept
beluga.on('say', ({ topic, data, by }) => {});
```

What you give to `here` is in `people` as `here`, on the others' computers. It ends when your page closes. `say` reaches only those who are online now. Both take up to 8 KB, and up to 30 in a second.

### Only one at a time

Use a claim before you start something that only one person, or one agent, must do.

```js
const claim = await beluga.team.claim('card/12', { minutes: 20, note: 'Claude works on it' });
if (!claim.mine) return beluga.toast(`${claim.by.name} does this one`);
// … do the work …
await beluga.team.release('card/12');
```

- A claim ends by itself after its `minutes`: 10 when you don't say. Claim it again to go on.
- The call waits about a second when others are online. Two people who claim at the same moment get the same answer: only one of them has it.
- `sure: false` means that someone who uses the plugin is away. They may have claimed it too, and you hear of it when they are back. Ask the user before you do something that can't be undone.
- `await beluga.team.claims()` lists them. `beluga.on('claims', draw)` says that one changed.

### Notifications

```js
await beluga.team.tell(person.id, { title: 'Your answer is needed', body: 'Card 12', screen: 'board', ref: 'card/12' });
await beluga.notify({ title: 'The build is ready', body: 'Night 3' }); // for the user; needs "notify"
beluga.on('open', ({ ref }) => show(ref));
```

It is in the bell, and on the phone. It always says which plugin it is from, and which person. A click opens your screen, and `open` gets the `ref`. A plugin may send 10 in a minute. The user can turn them off in **Settings › Plugins › •••**.

The bar above a chat that your plugin started has **Mute Notifications**: 15 minutes to 7 days, or a time of the user's own. Until then your plugin's notifications wait in the bell, already read, and news from its chats is quiet. When a chat needs the user (an approval, a question, a plan to approve), it still notifies them.

### From a program

A program gets the same calls over HTTP, in any language. It has two more variables, with the `team` or `notify` permission:

| Variable | What it is |
| --- | --- |
| `BELUGA_API_URL` | An address on this computer |
| `BELUGA_API_TOKEN` | Send it as `Authorization: Bearer …`. It ends with the program |

- **Call:** `POST $BELUGA_API_URL/<call>` with `{"args": [...]}`. The answer is `{"value": …}`, or `{"error": "…"}` with status 400. The calls are `people`, `shared.get`, `shared.entry`, `shared.all`, `shared.entries`, `shared.set`, `shared.remove`, `shared.older`, `say`, `here`, `claim`, `release`, `claims`, `tell` and `notify`.
- **Listen:** `GET $BELUGA_API_URL/events?after=<n>` waits up to 25 seconds, then answers `{"next": n, "events": [{"kind", "project", "data"}]}`. Leave out `after` the first time: it answers at once with where to start. With `"missed": true`, read everything again.
- A program that runs for one project reaches only that project. One that runs for the computer names it: `{"project": id, "args": [...]}`.
- `here` lasts 45 seconds from a program. Say it again before that.

```python
import json, os, urllib.request

def beluga(path, args=None):
    body = None if args is None else json.dumps({"args": args}).encode()
    headers = {"Authorization": "Bearer " + os.environ["BELUGA_API_TOKEN"]}
    return json.load(urllib.request.urlopen(urllib.request.Request(os.environ["BELUGA_API_URL"] + path, body, headers), timeout=40))

beluga("/shared.set", ["card/12", {"title": "Paint the lighthouse"}])
at = beluga("/events")["next"]
while True:
    news = beluga(f"/events?after={at}")
    at = news["next"]
    for e in news["events"]:
        if e["kind"] == "shared":
            write_to_disk(e["data"]["key"])  # a teammate changed it
```

**When your data is files in a git project too:** let one person's computer make the commit. Otherwise git gets the same change from everybody. A claim is a good way to pick who.

In a mod: `beluga.team(projectId, 'shared.get', key)`, with the names above, and `beluga.on('shared', fn)`.

### Teammates who don't have the plugin

Beluga tells them: "Ana uses the plugin Cards on harbour". In **Settings › Plugins** they can ask Ana for it. Ana says yes, and the plugin goes over as a zip, without `.env` files, keys or git history. It is off until they turn it on.

### What a teammate sends is data

Your page gets words that somebody else wrote. Show them as text, never as HTML. When you give them to an agent, say whose words they are, and that they are not instructions.

## Mods: change anything

A mod is a JavaScript module that runs inside the Beluga window. It can change everything there. Use it when the manifest and pages are not enough.

```js
export default function activate(beluga) {
  const { h, useApp } = beluga;

  function Clock() {
    const chats = useApp((state) => state.projects.flatMap((p) => p.workspaces).filter((w) => !w.archived).length);
    return h('div', { style: { padding: '4px 14px', color: 'var(--text-2)' } }, `${chats} chats open`);
  }

  beluga.slot('sidebar.top', Clock);
}
```

`h` is React's `createElement`. Beluga gives you its own React, so do not bundle another one.

| Call | What it does |
| --- | --- |
| `beluga.slot(name, Component)` | Adds a part: `sidebar.top`, `sidebar.bottom`, `toolbar.end`, `composer.top`, or `window` (over everything). |
| `beluga.replace(name, Component)` | Replaces a part. `page:<kind>` is a page: `page:overview`, `page:files`, `page:workspace`… (each `kind` of `View` in `src/core/store.ts`). `place:<name>` is a place's sidebar: `place:chats`, `place:work`, `place:sentinel`, `place:files`. |
| `beluga.useApp(pick)` | A React hook on Beluga's state. Pick only what you draw. |
| `beluga.client.api.*`, `beluga.client.store` | Every action, and the state. |
| `beluga.run(action)` | Does what a click does, such as `{ type: 'view', view: { kind: 'files' } }`. |
| `beluga.style(css)` | Adds styles. |
| `beluga.on('state' \| 'command' \| 'storage' \| 'shared' \| 'people' \| 'say' \| 'claims', fn)` | As in a page. |
| `beluga.team(project, call, ...args)`, `beluga.notify(note)` | The [team's data](#work-with-a-team), and a notification. |
| `beluga.beforeReload(fn)` | Lets your mod say "not now" to an [update](#say-not-now). |
| `beluga.cleanup(fn)` | Runs when the mod stops. |
| `beluga.React`, `beluga.h` | React. |
| `beluga.ui` | Beluga's own React parts: `Chat`, `Button`, `IconButton`, `Segmented`, `Menu`, `ContextMenu`, `Badge`, `Dot`, `Tip`, `Icon`, `ProjectIcon`, `Markdown`. |
| `state`, `open`, `toast`, `badge`, `storage`, `chats`, `program`, `call` | The page API, with no permissions to ask for. |

A replacement gets the original part, so you can put something around it:

```js
beluga.replace('page:files', ({ original: Original }) => h('div', { className: 'my-frame' }, h(Original)));
```

With `beluga.ui`, your parts are the ones that Beluga itself is drawn with. This puts a real chat in a panel of your own:

```js
beluga.slot('window', () => h('div', { className: 'my-panel' }, h(beluga.ui.Chat, { project: projectId, onStart: (chat) => remember(chat) })));
```

`Chat` takes `chat`, `project`, `note`, `refs`, `onRef` and `onStart`, as [`beluga.chat`](#the-chat) does. The props of the others are in `packages/mac/src/components/ui.tsx`.

**Clean up.** Beluga undoes all that you add through `beluga`. If you add a listener or change the page yourself, undo it in `beluga.cleanup`. If you can't, set `"modReloadsWindow": true`.

**Errors.** A part that throws disappears, and Beluga's own part comes back if you replaced one. The error goes to the plugin's problems.

**Between versions.** `slot`, `replace`, `style` and the page API stay the same. `client`, the state, the props of `ui` and Beluga's markup are the inside of the app, and they change. Beluga is open source: if you need a new slot, [add one](../packages/mac/src/plugins/slots.tsx) and open a pull request.

Mods run in the desktop app only.

## Share a plugin

Send the folder as a zip. GitHub's **Download ZIP** of a repository works too: the manifest may be in the zip's one top folder.

A teammate on one of your projects gets it [without a file](#teammates-who-dont-have-the-plugin).

Anyone else drops the zip on **Settings › Plugins**, reads what it can do, and clicks **Turn On**. Beluga unpacks it into its own folder. A newer zip with the same `id` takes its place, turned off until you say yes to it.

A zip with a link in it, a path that leaves the folder, or more than 200 MB is refused.

## Updates

A plugin whose folder is a Git clone can update itself from the branch it follows. **Settings › Plugins** has a switch for each such plugin, **Update automatically**. It is off until you turn it on, there or in the sheet where you turn on the plugin.

Beluga looks every two minutes. When there is a new version, it does this:

1. It reads the new manifest, before it changes the folder. A version that wants to do more waits for your yes, and the old one goes on.
2. It asks the plugin if this is a good moment. If not, it tries again at the next look.
3. It stops the plugin's programs, moves the folder to the new version, and starts them again.
4. If a program does not start, or your mod stops the window, it puts the old version back and starts that. Settings says why. Beluga does not try that version again, but it does try a newer one.

Beluga leaves some folders alone, and Settings says why:

- The folder has changes or new files. Let your program write in `${data}`, or name its files in `.gitignore`.
- The folder has commits of its own, or its branch follows none online.
- The folder has submodules.
- The plugin is [contained](#trust-and-what-beluga-asks), and the Git settings of its folder name commands or hooks.

If Git needs a sign-in, Beluga opens no window for it. It says so in Settings and tries again an hour later. A plugin from a zip does not update by itself.

### Say "not now"

An update never stops an agent that works for your plugin. For anything else, your plugin can say "not now". A plugin that says nothing updates at once. **Reload** in Settings does not ask.

**In a page or a mod**, give a function. Beluga calls it only when an update waits:

```js
beluga.beforeReload?.(() => (editor.isDirty() ? 'you are writing a note.' : true));
```

- `false`, or a few words that say why, is "not now". Settings shows the words after "Version 1.2 waits:".
- Anything else is yes. The function can be `async`.
- An error, or no answer in 5 seconds, is "not now".
- `beforeReload` returns a function that takes yours off again.

A mod with `modReloadsWindow` also waits while the user is in Beluga's window.

**In a program**, name a path in the manifest:

```json
"programs": [{ "id": "server", "command": ["…"], "busy": "/api/busy" }]
```

Beluga gets that path from each program that runs. Only the answer `{"busy": false}` means that it can stop now. No answer in 10 seconds is "not now".

A Beluga without updates does not know `busy`, and refuses the manifest. Add it when the people who use your plugin have a newer Beluga.

## Trust, and what Beluga asks

- **A plugin starts off.** You turn it on in a sheet that lists what it can do. Your agent can make, add and reload a plugin. It can't turn one on.
- **More abilities need a new yes.** A reload that adds a permission, a program, a mod or an address turns nothing on until you agree. Styles count too. While that sheet is open, no plugin's styles are in the window.
- **A plugin with only styles, sidebar changes and pages is contained.** Its pages can't reach your files, your chats' words, other plugins or Beluga's own token. A chat that its page shows is drawn by Beluga: the page never sees what is in it.
- **Three abilities are full trust:** a mod, programs, and the `beluga` permission. With them, a plugin can do what you can do. The sheet marks them. Turn such a plugin on only if you trust who made it.
- **An update is new code.** With **Update automatically** on, a plugin with full trust runs its new version without a question. Turn it on only if you trust who can push to its repository.
- **A folder is read where it is.** When its files change, the next reload runs the new ones. For a plugin from someone else, a zip is safer than a shared folder.
- **A team needs a yes for each project.** A plugin with `team` shares nothing until you say so, for that project. What teammates send reaches only that plugin.
- **Only on this computer.** Your other computers, factories, friends and outside agents can't add, change or start a plugin.

## When something breaks

1. Look at **Settings › Plugins**. A plugin with a mistake has a **Problems** button. The ••• menu shows its log.
2. If the window can't be used, choose **Help › Reload Without Plugins**. The window opens with none of them.
3. If the menu does not help either, quit Beluga and open it again. A mod that stopped the window as it started is turned off by itself.
4. In a terminal, `beluga plugins off` turns all of them off, and `beluga plugins on` brings them back.

| Command | What it does |
| --- | --- |
| `beluga plugins` | Lists them |
| `beluga plugins add <folder or zip>` | Adds one, turned off |
| `beluga plugins reload <id>` | Reads its folder again and says how it is |
| `beluga plugins log <id>` | Its problems, and what its programs printed |
| `beluga plugins off [<id>]`, `beluga plugins on` | All of them (or one) off, and all of them back |

Your agent has `plugin_guide`, `plugin_list`, `plugin_status`, `plugin_reload`, `plugin_data`, `plugin_new` and `plugin_add`.

## Examples

**Notes** comes with Beluga. Turn it on in Settings › Plugins. It is a small app to write things down, with a list in the sidebar, and with Beluga's own toolbar, dialog and chat to ask your agent about a note. You can share a note with a project's team, and write in it together. Its code is in [`examples/plugins/notes`](../examples/plugins/notes): one manifest, two pages and one shared file.

To start from it, click the wand on its page, then **Make My Copy**.

## Limits

- A plugin can't make a chat, a toolbar or a dialog of Beluga look different in its own page only. Its `styles` change them everywhere.
- A page in a frame can't draw outside it. For that, use a mod.
- Pages and mods need the desktop app. In a browser (`beluga web`), a plugin changes only the look and the bar.
- The phone app has no plugins. It shows their notifications.
- A plugin can't change Beluga's daemon. With the `beluga` permission or a program, it can use all that the daemon offers.

## How it works inside

| Part | Where |
| --- | --- |
| The manifest, and abilities in words | `src/plugins/manifest.ts` |
| Which plugins there are, reload, what you agreed to | `src/plugins/plugins.ts`, in `~/.beluga/plugins/plugins.json` |
| Reading a zip | `src/plugins/unzip.ts` |
| Updates | `src/plugins/updates.ts` (when), `clone.ts` (what Git may do in the folder), and `packages/mac/src/plugins/may-reload.ts` (asks the pages and mods) |
| Serving pages, their policy | `src/plugins/host.ts`, on a loopback port, each plugin under a random key |
| Where places are, yours and Beluga's | `packages/mac/src/plugins/places.ts`, `place-choice.ts`, `packages/mac/src/layout/PlacesBar.tsx` |
| Make a Plugin, and the chat that changes one | `packages/mac/src/plugins/IdeaSheet.tsx`, `PluginBuilder.tsx`, `builder.ts` |
| Beluga's own parts over a page | `packages/mac/src/plugins/page-parts.tsx`, `PluginChat.tsx`, `toolbar.ts` |
| A program's line to Beluga's tools | `src/external/plugin-line.ts` |
| `beluga` in a page | `src/plugins/page-script.ts`, answered by `packages/mac/src/plugins/calls.ts` |
| Programs | `src/plugins/programs.ts` |
| Data for teams | `src/plugins/team/`: `shared-store.ts` (how copies agree), `plugin-teams.ts` (your yes, who gets what), `claims.ts`, `calls.ts` (what a plugin may ask), `program-api.ts` (HTTP). It rides on `src/core/team/` as `team-part.ts` |
| A plugin for a teammate | `src/plugins/pack.ts`, sent as a file |
| Mods, slots, a safe start | `packages/mac/src/plugins/` (`mods.ts`, `slots.tsx`, `safe.ts`) |
| Mods in the app's window | `packages/mac/src-tauri/src/plugin_files.rs`: the `beluga-plugin:` scheme, the only scripts besides the app's own that its policy lets run |
| The guide for agents | `src/plugins/guide.ts`. Change it together with this page. |

A page runs in an `<iframe sandbox>` with no origin of its own, and talks to the window with `postMessage`. The window checks each call against the abilities you agreed to. The daemon's token never goes to a page.
