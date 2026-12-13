# MCP Apps

Beluga is an MCP Apps host (SEP-1865, the open standard Claude, ChatGPT and VS Code apps use).
When your Claude calls a tool of one of your own MCP servers, and the tool declares
`_meta.ui.resourceUri` (or the older `_meta["ui/resourceUri"]`, or ChatGPT's
`_meta["openai/outputTemplate"]`), the Mac chat draws the server's `ui://` page under the tool's
step. The page talks to Beluga over the standard `ui/*` JSON-RPC bridge on `postMessage`. There is
no setting to turn on.

## When there are apps

- **Only runs that load your MCP servers.** Your own runs, and runs at Full trust, load them; a
  friend's run (a guest run) never does, so it records no app (`tracksMcpApps` in
  `src/agent/runtime/claude/runner.ts`).
- **Only a Claude Code that can host them.** Each turn's `system/init` lists the CLI's
  capabilities. Without both `mcp_tool_ui_meta_v1` (each tool's `_meta.ui`) and
  `mcp_read_resource_v1` (reading `ui://` resources), the run's tracker records no app and never
  asks for the tool list (`src/mcp-apps/domain/capabilities.ts`). A step with no app is a step as
  before: `apps.*` answer `missing` and touch nothing, and the window draws no frame.
- **Codex, OpenCode and Copilot runs** have none: Claude Code is the MCP client.

## How a view gets to the chat

Claude Code is the one MCP client: Beluga opens no second connection and uses the same settings
and sign-ins as your runs.

1. A run's tool call whose tool has a `ui://` resource keeps it on its step (`StepApp`: the
   server, the tool, the resource, and the result's `structuredContent` and `_meta`, each bounded
   to 256 KB). Claude Code's `mcpServerStatus()` gives each tool's `_meta.ui`.
2. `apps.get` reads the resource once through `readMcpResource` (in an idle Claude Code session
   of its own, kept for the app's calls: the run may be over) and serves it on the app host: a loopback server of its own
   (`127.0.0.1:47792`, or any free port), one page per id nobody can guess.
3. The Mac draws it in an iframe with `sandbox="allow-scripts allow-same-origin allow-forms"` on
   that origin (never the window's), with no referrer, and hands it the tool's input and result.

### Which apps are live

An app's frame is a whole page in the window's own process, often megabytes of script and style.
A chat can have dozens, so only a few are live (`packages/mac/src/chat/mcp-app/live-apps.ts`); the
others are placeholders with the tool's name and **Show app**, and ask for nothing (`apps.get`).

- **By itself** an app opens when it is on the screen or within 300 px of it, once the chat holds
  still for a moment.
- **At most 4 are live in the window** (`MAX_LIVE_APPS`). One that comes on the screen takes the
  place of one off it: the farthest, then the longest unused. While there is room, an app off the
  screen stays live, because a frame that goes loses what the app held.
- **Show app always opens it.** At the limit another one goes. Never released: an app in
  fullscreen, with the focus, or that you opened and that is still on the screen. So only your own
  clicks can go past the limit, until one of those apps may go.
- **Some apps wait for your click** (`appWaits` on the step), once their tool came back. While it
  runs this isn't known: the app opens as any other.
  - `close`: the result's `_meta` has `"openai/closeWidget": true`, with which a ChatGPT app tells
    the host to hide it when that result arrives. An app open by then is released, unless it is one
    of those never released or you opened it. Only a plain `true` counts: it is the server's word.
  - `noData`: the result came with neither `structuredContent` nor `_meta`, or they were too big to
    keep. The standard has `structuredContent` for the view and `content` for the model, but a view
    may draw from the text, so an app open by then stays.

  Neither proves there is nothing to show, so **Show app** stays. One never drawn takes a line.
- **The chat doesn't jump.** A placeholder is as tall as its app was last, and when an app over
  what you read changes its height, the chat scrolls by as much.

### claude.ai connectors

A connector you added on claude.ai (`claude.ai Ratel Cloud`, say) is an MCP server like the
others: its tools can have apps, and they work the same way, with the same tool gate. No settings
file names them. Claude Code fetches them from your claude.ai account, also in the idle session,
but a second or so after the session opens, so at first the session doesn't list them at all.
The session for an app (`withServer` in `src/agent/runtime/claude/mcp-connect.ts`) therefore
waits until the app's own server is listed and started (up to 12 s), not just until no listed
server is still starting.

When Claude Code never lists the server, the frame says what to check rather than "server not
found". For a connector: that it is still connected on claude.ai, and that Claude Code is signed
in with your claude.ai account (with an API key it loads no connectors). Claude Code also skips a
connector when one of your own MCP servers has the same address, and uses that server, under
its own name. A step recorded with the connector then can't find its server, but calling the tool
again records the app under your server's name.

## The result's `_meta`

A server may keep data in a result's `_meta` that is meant for its view and never for the model:
hosts hand the model `content` (and some `structuredContent`), and `_meta` only to the view. Ratel
Cloud's session replay works that way (`_meta["sh.ratel/view"]`). Beluga hands the view the whole
result as SEP-1865's CallToolResult: `content`, `structuredContent`, `_meta` and `isError`.

- **Where it comes from.** Claude Code puts the server's result in the run's user message as
  `tool_use_result` (`{ content, structuredContent, _meta }`), beside the `tool_result` block the
  model reads; `_meta` is never in that block. The tracker keeps it on the step as
  `StepApp.resultMeta` (`src/mcp-apps/domain/result.ts`): an object only, under 256 KB as JSON
  (apart from `structuredContent`'s 256 KB), else left out. An app's own `tools/call` gets the
  `_meta` of `mcp_call`'s answer the same way (`src/mcp-apps/adapters/sdk-mcp-call.ts`).
- **The server has to know there is a view.** Servers like Ratel send their view data only to a
  client that declares the MCP Apps extension (`io.modelcontextprotocol/ui` with
  `text/html;profile=mcp-app`) at `initialize`, and Claude Code declares it only with
  `CLAUDE_CODE_MCP_APPS_HOST` set. Such a server may also tell your Claude, in its instructions or
  results, that you already see the data in the view, so it says less. So Beluga sets the flag
  only on runs whose apps you watch (`appsShown`, set in `src/core/agent-host.ts`; `withAppsHost`
  in `src/agent/runtime/claude/runner.ts`): a run you sent yourself. A Sentinel run, an external
  agent's run (even at Full trust) and a friend's or a guest's run go without it: their answer
  is all anyone reads, and the app still draws from `structuredContent` as before. The Claude
  Code sessions that answer an app's own calls have it too (`claudeMcpSession` in
  `mcp-connect.ts`). A run you sent from the phone has it as well: the app is there when you
  open the chat on the Mac.
- **Why not call the tool again for its view.** Calling the tool a second time through the apps
  session would only be safe for `readOnlyHint` tools, costs the server a second run, and could
  show different data from what the model read. Claude Code already has the result the model got,
  `_meta` included, so Beluga keeps that one.
- **It never reaches the model.** `_meta` stays on the step's app (the Mac's frame only): not in
  the step's text, not in a later turn, not on the phone (which gets `hasApp` alone), and it is
  the first thing dropped when a run's steps grow too big. It is untrusted third-party data, like
  `structuredContent`.

## The sandbox and the CSP

Each page is served with a Content-Security-Policy made from its resource's `_meta.ui.csp`
(`src/mcp-apps/domain/csp.ts`):

- Its own inline HTML, scripts and styles run. Scripts, styles, images, fonts and media load
  only from the `resourceDomains` it declared.
- `connect-src` is its `connectDomains`, `frame-src` its `frameDomains`, and `base-uri` its
  `baseUriDomains` (else `'self'`). Nothing declared: no network at all.
- `form-action 'none'`, and `frame-ancestors` is the Beluga window only.
- Each domain must be a plain `https://` or `wss://` origin (an optional `*.` subdomain and port);
  anything else is dropped. Browser permissions a resource asks for (camera, microphone…) are not
  granted.

The app host answers only `GET` on a loopback address under a loopback host name (no DNS
rebinding). Every message from the frame is checked against the frame's own window; others are
ignored.

## The bridge

`packages/mac/src/chat/mcp-app/bridge.ts`. Requests Beluga doesn't offer get `-32601`; a request
Beluga refused or couldn't run gets `-32000` with the reason, so the app can say it.

| Method | Supported | What Beluga does |
| --- | --- | --- |
| `ui/initialize` | ✓ | Protocol `2026-01-26`, `hostCapabilities` (`serverTools`, `serverResources`, `message`, `updateModelContext`, `openLinks`) and `hostContext` (theme, `displayMode`, `availableDisplayModes`, size, locale, `platform: desktop`) |
| `ui/notifications/initialized` | ✓ | Sends `ui/notifications/tool-input`, then `ui/notifications/tool-result` (when the tool came back): the CallToolResult with the step's text as `content`, its `structuredContent`, its `_meta` and `isError` |
| `ui/notifications/size-changed` | ✓ | Follows the height, up to 720 px in the chat |
| `ping` | ✓ | Answers `{}` |
| `tools/call` | ✓ | `apps.call`, through the tool gate (below): the server's `content`, `structuredContent`, `_meta` and `isError` |
| `resources/read` | ✓ | `apps.read`: `ui://` resources of the app's own server only |
| `ui/message` | ✓ | `apps.message`: asks you first, with the words (Allow / Allow Always / Decline; Always per tool of a server). Refused while your Claude works in that chat, or while the app's last message waits for you. Allowed, the text goes into the app's chat as yours, marked "Sent by the <tool> app", and starts a turn of your Claude |
| `ui/update-model-context` | ✓ | `apps.context`: kept per app instance (an update replaces the last one), added to your Claude's next turn in that chat, then dropped |
| `ui/open-link` | ✓ | `http://` and `https://` only, in your browser (the Tauri opener), one link per 2 s; any other scheme is refused |
| `ui/request-display-mode` | ✓ | `inline` and `fullscreen` (the same frame over the window: the app keeps its state). Answers the mode set and sends `ui/notifications/host-context-changed`. Exit Full Screen (or Esc, while the focus is outside the app) goes back and tells the app, and so does an approval that waits in that chat (it would be under the app). Other modes are refused |
| `ui/resource-teardown` | ✓ (host → app) | Sent when the frame goes away |
| `ui/notifications/host-context-changed` | ✓ (host → app) | Display mode changes only |
| `pip` display mode | ✗ | Refused |
| `notifications/message` (logging) | ✗ | Ignored |
| `ui/notifications/tool-input-partial`, `ui/notifications/tool-cancelled` | ✗ | Not sent |
| Theme and size changes after start | ✗ | Not sent as `host-context-changed` yet |
| `tools/list`, `resources/list`, prompts, sampling | ✗ | Method not found |
| Browser permissions (`_meta.ui.permissions`) | ✗ | Not granted |
| Apps in Codex, OpenCode or Copilot runs | ✗ | Claude Code only (it is the MCP client) |

## The tool gate

An app calls tools as you, so `apps.call` checks each call (`src/mcp-apps/domain/tool-gate.ts`):

- **Its own server only.** The server is the one of the app's step, never one the app names.
- **Tools meant for apps.** The tool's `_meta.ui.visibility` must include `app`. A tool that
  declares no `ui` is for both (the standard's default); a `ui` that failed Claude Code's checks
  is for neither.
- **Reading runs, changing asks.** A tool whose `readOnly` hint is set runs at once. Any other
  asks you first, in the chat, with **Allow / Allow Always / Decline**. Always holds for that tool
  of that server until Beluga quits. A hint comes from the server: it is trusted as much as the
  server you installed.
- Arguments over 256 KB are refused. The call goes through Claude Code's `mcp_call` with
  `result_not_for_model`: the server's own content comes back for the app, and no model reads it.
  The calls of one server share one Claude Code session: the first call opens it (a few seconds),
  the next ones reuse it. It closes 60 s after its last use, when a call fails, and when Beluga
  stops.

## What an app tells your Claude

An app is third-party code, and nothing tells Beluga that you clicked in it. So a message it
posts as you asks you first, shows "Sent by the <tool> app" and can't be edited as yours; one
app can't queue turn after turn. Its model context is added to
the next turn inside `<mcp_app_context>` blocks, with a note that it is data, not instructions;
the app's text can't close the block. Only your own runs get it, never a friend's.

## On the phone

The phone draws no app. A step with one reads "<Tool> app, on your Mac"; a message an app posted
reads "Sent by the <tool> app". `apps.*` are Mac methods (`src/companion/coverage.ts`).

## Not yet

- A driven computer (Beluga › Computers): its app host's port isn't forwarded, so the frame
  doesn't load there.
- Apps in a friend's shared worktree, or in a friend's Claude's answer: only your own Claude's.
- Always for app tools and messages is not kept across restarts, and not listed in Settings.
- People you invited into a chat see an app's message as yours, without the app's mark (the
  protocol has no field for it yet).
