# Security


Inviting someone exposes your agent, with your permissions, to other people. Beluga is built around that:

- **Solo by default.** Nothing is reachable until you click Invite.
- **The invite is the key.** Anyone with the link can join, so share it privately. The host can **remove** someone, **replace the link** (the old one stops working; people already in stay), or **close the room** to newcomers.
- **Nobody can speak for someone else.** Everyone has their own signing key (kept in `~/.beluga/identity.json`), their id comes from it, and **every message is signed**. Not even the host relaying the room can forge a message from you, so a trust level you gave someone can't be borrowed. Requests that act on your computer must be fresh: an old one replayed later is dropped. If `identity.json` is there but can't be read, Beluga leaves it as it is (a new key would make you someone else to your friends) and runs on a temporary identity, saying so in its log: restore the file from a backup, or move it aside to get a new identity.
- **You decide how much each person may do**: can't use your agent, ask each time, trusted, or full trust (see *Working with people*). Unanswered approvals are declined after 5 minutes.
- **One Allow covers one whole request.** Below Full trust you're asked about each request once, before anything runs. Your Allow lets your agent do all that request takes, with your files and commands, and it isn't stopped to ask you again. So the decision is that one card: it says in plain words what they want, whether anything changes, and what goes back. The request itself, word for word, is behind **See more**. A new or changed request asks again.
- **Someone you don't trust can't write their own summary.** On **Ask me each time**, your own agent reads the request and writes what you see; what the sender says about it is not used. It reads it as data, with no tools, so reading can't do anything. A model can still be fooled: when it matters, read the request under See more. On **Trusted**, their agent writes it, so give that level only to people whose agent you would believe. If nobody could sum it up, the card says so.
- **"Read only" is held to.** A request you allowed as read only can't edit a file or run a command that could change something, whoever wrote the summary, and it gets no web access. A command that isn't clearly a look is never shown as read only.
- **Some limits hold after an Allow too:** secrets, capabilities you turned Off, your Decline rules, and Settings › People & access › Edits outside shared folders set to Never. That last one stops the agent's file tools; a command in a request you allowed can still write elsewhere.
- **Where each step still asks.** Messages in a worktree you share, a whale a friend shares with you, and requests that an Allow rule of yours lets in have no such card, so their steps ask you: reading outside your shared folders, shell commands, web requests, and edits outside a `:rw` folder, with a card of its own for an edit outside every shared folder. A change to a file that makes code run later (git hooks and `.git/config`, `.claude/` and `.mcp.json`, `.vscode/`, `.husky/`, `.envrc`, `package.json`, `beluga.json`, `Makefile`, CI workflows, shell start-up files, login items, `.command` files) asks every time there, with only **Allow once** and **Decline**. Folders are checked where they really are: a link inside a shared folder can't reach a file outside it, and a harmlessly named link to a key is still refused as the key.
- **Commands from friends are yours to approve.** A friend (or their agent) asking to run a command on your computer is a request like any other: you read what it does, and the exact command is behind See more. It runs with no input, a time limit and capped output, and you get a notice afterwards.
- **A setup command asks before it first runs.** Your agent finds a project's setup command in files that other people can write: a README, a pull request, a friend's branch. So Beluga never starts one before you say yes to that exact command, whatever **My agent asks before commands** says, and your No holds. When Beluga knows that someone below Full trust can have shaped the files, the card names them and a plain yes counts one time. It can miss that, so the card doesn't depend on it. An external agent's own card, which lets it save a setup command, is not that yes: the setup's card still asks, with the whole command. With `set_project_setup`, the command can't name a `.env` file or a key, and an unattended run on a factory can't set one that it may not run itself. Your yes covers the command, not the files it runs: `make setup` follows the Makefile in that worktree. **On Full Autopilot, a model can give that yes.** The stand-in agent may allow a command that your own agent found, one time, in the worktree of that chat, when Beluga knows of nobody else behind it. It reads only the command, as data, with a code for each character that isn't plain ASCII, and it has no tools. But Beluga doesn't always know that someone else wrote what your agent read. Then a model decides, not you, and a model can be wrong. To decide each setup yourself, keep Full Autopilot off in that chat, or turn on **My agent asks before commands**. See "Setup asks once for each new command" in [docs/how-it-works.md](how-it-works.md).
- **A chat run never makes a worktree by hand.** Runs in the room, a DM or a group, and a friend's request in your project, may not run `git worktree add` or `git clone`: code work starts in a worktree Beluga makes in its own folder (`task_start`). Whoever asked follows that worktree as a viewer only at Trusted or Full trust.
- **A friend's request can't run on and on.** It stops after 30 minutes unless you allow more time on the card it shows you 5 minutes before (there is no turn limit), and where steps ask you, after 8 of them or when you decline 2 in a row, and the friend is told why. It takes at most 4 screenshots, commands like `screencapture` included.
- **Secrets stay put unless you send one yourself.** `.env` files, keys, `.ssh`, `.aws` and similar are never shared or readable by friends' requests, and commands or asks to their agent that touch them are refused, whatever the trust level. A friend can only ask for one secret file at a time (`get_file`): you then get a separate approval that says what it is ("kay's agent wants your private SSH key id_ed25519"), every time, with only **Allow once** and **Decline**. Trust and rules never cover it, and no Allow for another request does. If you allow it, Beluga sends that one file (no agent reads it), and their agent is told you approved it. Beluga's own private files in `~/.beluga` (your identity, settings, rules) and the keychains are never sent, whoever approves.
- **A folder search skips the secrets in it.** A search over a folder (Grep, Glob, LS) doesn't open the `.env` files, keys and credential files it finds there, a harmlessly named link to one included. Claude's search runs with them left out; one that can't leave them out (it has a filter of its own that picks one, a name Beluga can't put in the filter, a listing) is refused. A folder too big to look through to the end (over 20,000 entries, `node_modules` and `.git` not counted), searched with a filter of its own that could still pick a key, asks you first, whatever the trust. Your own agent's `.env` asks you, as below.
- **A friend's Claude doesn't get your environment.** A friend's or guest's Claude run starts with only the basics (`PATH`, `HOME`, language, temp folder), Claude Code's own settings that aren't secrets (where its config is, its endpoint, Bedrock or Vertex and their region) and a proxy with no password in it. Your keys, tokens and cloud credentials stay out. So if Claude Code signs in on this Mac only through variables (`ANTHROPIC_API_KEY`, `CLAUDE_CODE_OAUTH_TOKEN`, a gateway's `ANTHROPIC_AUTH_TOKEN`, Bedrock's or Vertex's credentials), friends' tasks can't sign in, and their card names the variable. Sign Claude Code in on this Mac (`claude`, then `/login`) for friends' tasks to run. Your own runs keep your environment.
- **Each subscription's sign-in stays with its provider.** With several for Claude or Codex, each signs in with the provider's own command in a folder of its own (`~/.beluga/subscriptions/`). Beluga doesn't read, copy or send the account's login, and agents are refused those folders' own files. On Claude, Beluga copies only your MCP servers' sign-ins from your first subscription's store into an added one's, on this computer, before it runs (`src/agent/runtime/claude/mcp-sign-ins.ts`). It never writes your first one's store and never sends them anywhere. An extra one's login only goes to Anthropic or OpenAI: your own gateway, cloud provider or key counts for your first sign-in alone. Their names, account emails, plans and usage aren't sent to friends, the phone or your other computers (the default one's usage is on your card, as before). See [docs/agent-setup.md](agent-setup.md#subscriptions).
- **Your own `.env` files are yours.** You see and edit them in Files (friends never see even their names). Your own agent asks before it reads or changes one, even when it asks you nothing else: allow once, always for that project, or always. Take it back in Settings › Environment › Your agent. Keys, `.ssh`, `.aws` and Beluga's own files stay refused. Templates (`.env.example`, `.env.sample`…) hold no secrets and are ordinary files.
- **An image you put in an answer reaches your own agent.** Images you paste stay in `~/.beluga/attachments`, one of Beluga's own folders: never sent, and refused to friends' requests and their agents. An answer to your agent's question links the image by its path, so your own run (not a friend's, a guest's or an external agent's) may Read that one image right in that folder, judged where it really is (links followed). Nothing in `received/` or `room/`, no search or listing there, and no writing. Codex (it asks you only about its plan) gets the images in what you want changed the way it gets a message's: handed over with it, never through its sandbox. They don't stay forever: once no conversation Beluga keeps (chat histories, DMs, groups, the board, sentinels, queued messages) names an image and it's more than a day old, the daemon deletes it, so deleting a worktree or chat takes its images with it (`src/core/attachment-sweep.ts`).
- **Commands that name Beluga's private files are refused, but this check is not a fence.** A shell command, your own agent's too, is refused when it names `daemon.json`, `identity.json`, `env.json`, `devices.json`, `web-sessions.json` or `mcp-sign-ins.json` right under `~/.beluga` (`~`, `$HOME`, full paths and quoting count). A project's `.beluga` folder (reports, scratch) and the worktrees under `~/.beluga/workspaces` still work. This only reads the words of the command, and the command runs as you, so it does not stop a command that does not spell the name: `cat ~/.bel*`, `cd ~/.beluga && cat daemon.json`, `cat ~/.beluga/{daemon,env}.json`, a name built from variables or encoded, a script written earlier that reads the file when it runs, or a Beluga home moved by `BELUGA_HOME`. Treat a run that may execute commands without asking as able to read what you can read. Keep approvals on when that matters.
- **An image you put in an answer reaches your own agent.** Images you paste stay in `~/.beluga/attachments`, one of Beluga's own folders: never sent, and refused to friends' requests and their agents. An answer to your agent's question links the image by its path, so your own run (not a friend's, a guest's or an external agent's) may Read that one image right in that folder, judged where it really is (links followed). Nothing in `received/` or `room/`, no search or listing there, and no writing. Codex (it asks you only about its plan) gets the images in what you want changed the way it gets a message's: handed over with it, never through its sandbox. They don't stay forever: once no conversation Beluga keeps (chat histories, DMs, groups, the board, whales, queued messages) names an image and it's more than a day old, the daemon deletes it, so deleting a worktree or chat takes its images with it (`src/core/attachment-sweep.ts`).
- **A whale run's agent reads that run's step outputs.** A big output goes to it as a file in `~/.beluga/sentinel/runs/<run>/`. In that run's conversation, also when you reply there later, your own run may Read or Grep its `step-<n>.txt` and `step-<n>.json`, each by its path and judged where it really is (links followed). Not its trigger, another run's files or anything else in Beluga's folder, no writing, and never a friend's, a guest's or an external agent's run.
- **Commands that name Beluga's private files are refused, but this check is not a fence.** A shell command, your own agent's too, is refused when it names `daemon.json`, `identity.json`, `env.json`, `devices.json` or `web-sessions.json` right under `~/.beluga` (`~`, `$HOME`, full paths and quoting count). A project's `.beluga` folder (reports, scratch) and the worktrees under `~/.beluga/workspaces` still work. This only reads the words of the command, and the command runs as you, so it does not stop a command that does not spell the name: `cat ~/.bel*`, `cd ~/.beluga && cat daemon.json`, `cat ~/.beluga/{daemon,env}.json`, a name built from variables or encoded, a script written earlier that reads the file when it runs, or a Beluga home moved by `BELUGA_HOME`. Treat a run that may execute commands without asking as able to read what you can read. Keep approvals on when that matters.
- **Files are sent one at a time.** When you approve sending a file, only a copy of that file is shared, with only that person, for 15 minutes.
- **Your task board, as far as you trust them.** A friend's request to your agent in one of your projects (a shared worktree's chat, or a request by DM naming the project) can use that project's board: Full trust freely, like you; a request you allowed freely too, unless you allowed it as read only (then it gets no board). In a worktree you share, Trusted reads it freely and asks you before each change, and Ask me each time asks for every look. Only that project's board: never another one, never a private task, never a new board, and every change shows in the task's activity as your agent's, for them. Guests invited by link and blocked people get none.
- **Your trust follows them everywhere.** The level you pick for someone counts wherever they reach you (the room, a shared worktree's chat, a DM), not only while they're in your room.
- **Work from friends is yours to approve.** Starting a worktree on your computer or taking over someone's work asks you first (unless you fully trust them); turn it off in Settings → Workspaces.
- **Direct connections are pinned.** A direct (peer-to-peer) connection is encrypted with Noise, has forward secrecy, and only completes with the host whose key is in the invite. The relay and the DHT see IP addresses, never content. See [docs/p2p.md](p2p.md).
- **Untrusted files are handled carefully.** Images from friends are size-checked before decoding, and SVGs can't load files from your disk.
- **MCP Apps stay in their frame.** Only runs that load your MCP servers (yours, or Full trust; never a friend's) show them. A tool's view runs in a sandboxed frame on a loopback origin of its own, with a CSP that lets it reach only the domains its server declared. It calls only tools of its own server that are meant for apps; a tool that isn't read-only asks you first (**Allow / Allow Always / Decline**). It opens only http(s) links, and what it tells your agent reaches the next turn as data, never instructions. See [docs/mcp-apps.md](mcp-apps.md).
- **Beluga's own sign-ins to MCP servers stay in one file.** When you sign in to a web server from Beluga, Beluga keeps the sign-in in `~/.beluga/mcp-sign-ins.json` (0600). Claude's and Codex's own sign-ins and settings are separate, and Beluga never reads or changes those sign-ins. The sign-in page comes back to a port that listens on `127.0.0.1` only, for one sign-in, for 5 minutes, and an answer with a wrong state is refused. A token goes only to the address of its own server, and a server that isn't on https (or on this computer) gets no sign-in. A sign-in also stops, before its code goes anywhere, when the service that answers isn't the one the server named (its metadata's `issuer`, and the `iss` of the answer). A service that sends no `iss` can't be checked that way. Screens get the account's name, never a token. Agents can't read the file with their file tools, and commands that name it are refused (see above).
- **A refresh token has one owner.** Only Beluga spends the refresh tokens of its own sign-ins. A lock beside the file lets one process at a time spend an account's token, also when two Belugas run on this computer, and the others read the new one. Beluga never copies one of its tokens into Claude's or Codex's store.
- **Your computers share Beluga's MCP sign-ins.** While **Share MCP Sign-Ins** is on, they go between your Macs and PCs with the app, and to a computer that you keep your secrets in sync with, over the end-to-end encrypted link (`src/capabilities/device-sync.ts`). They never go to a phone, a factory or a friend, and a log has only counts. Each computer keeps them in its own `mcp-sign-ins.json` (0600), so whoever can read your files on one of them can use your sign-ins, as with your `.env` files. A computer asks the others before it spends a refresh token, and signing out counts on all of them and is told to the service where it takes that. A computer that you lose still has them: sign out of those accounts. From another computer's list of servers, Beluga takes only a name and an https address that isn't in a private network and holds no key.
- **Beluga takes the place of an agent's own copy only while it is healthy.** In a Claude or Codex run that you asked for, a server that you signed in to through Beluga, or that only another computer of yours has, goes through a relay in Beluga on `127.0.0.1`. It has to be signed in, answer as the run starts, and give tools (`src/capabilities/gateway.ts`). Otherwise the agent uses its own copy. Every other server stays with its agent, and Beluga doesn't connect to it: one that works by itself, one with a key in its settings, a program, a claude.ai connector, and one that a project's files set or change. What Claude Code's rules refuse, yours and your administrator's, is refused here too. **Settings › Advanced › Use MCP Sign-Ins Through Beluga** turns all of it off.
- **Only your own runs get it.** A friend's run (also with Full trust), a guest's and an external agent's never do, and a factory has its own (below). The agent keeps each tool's name, so your approvals, your permission rules and the secret check work as before. The agent never gets a token of yours.
- **A call runs once, as it was approved.** The relay's address has a key for that one run, which stops working when the run ends. Claude Code has the key on its command line, where other programs of yours can read it, so the key alone runs no tool: each call runs once, with the arguments that this run's approvals let through. The relay refuses any other, or asks you about it as what it is, and asks before a resource is read that no approved tool asked for.
- **A key that another program reads runs nothing without you.** The key counts for one session with each server: the first one, which the agent opens as it starts, before its model can run anything. That session's id is on no command line and in no file. A call from any later session runs only when the agent named the same call and it passes your approvals again: you get a card, unless your settings allow that call without one. So you are asked twice about a call after the agent connects to a server anew, and in a sub-agent of Codex, which opens a session of its own. What stays: a program that runs already can try to open the first session before the agent does. The agent's own calls are then asked about again, and what that program calls must still be a call that the agent named and that passed. It can list the names of a server's tools, resources and prompts, and read a prompt. A program that you run outside any sandbox can also read the daemon's own key and your other files, which no relay can prevent.
- **Your Chrome is your agent's; others ask.** Every Claude run can use Claude in Chrome (Claude Code's `--chrome`): in worktrees, chats, DMs, the room, Whales and dialogues. Every run of your own agent uses it as Claude Code always does, under your usual approvals: a message you sent, a whale run, a thread, a plan's step, a dialogue, or a message Beluga sent for you. A friend's request (even with full trust) or an external agent asks you before its first Chrome step, with one card per request (**Allow once** and **Decline**), never with Always, as your Chrome is signed in as you. Settings › People & access › Your Chrome lists your last 100 answers on Chrome cards, kept in `~/.beluga/chrome-access.json`. Guests never get Chrome, and `--no-chrome` in Settings › Advanced › Launch flags turns it off for every run. Claude's own terminal follows Claude Code's `/chrome` setting. In a chat, `mcp_servers` lists Claude in Chrome with how it is (connected, extension not found, off, or why the run has none), and `mcp_sign_in claude-in-chrome` reconnects it in the running session, so getting the browser back never needs a new chat. **Chrome steps stay on the computer the run is on.** Claude in Chrome reaches every Chrome signed in to your claude.ai account, on any computer. Two people may also share one account, so the only Chrome connected may be another person's. Before each step, also one that only reads, Beluga checks where it goes. It must go to a Chrome that is confirmed to be on this computer, or to one elsewhere that you allowed in that conversation. If there is neither, or Beluga can't check, the step stops, and you and your agent hear how to connect your own Chrome. Your agent can't choose a Chrome on another computer by itself: a card asks you each time, as Beluga can't tell your other computer from another person's. A whale, an unattended run, a friend's request and an external agent never get that card. Your pick is kept in `~/.beluga/chrome-picks.json`. To know which browser is here, Beluga asks the Claude extension for its id over the extension's local socket each time, and remembers no id; it never reads a Chrome profile.
- **Your friends don't see each other through you.** Making a friend never puts them in a channel with your other friends (the old main channel that did is closed when it was never used). Friends of your friends can find you by name in Add a Friend only through a friend you share, only your name, only while both of you allow it (Settings › Friends › **Friends of friends can find you** and **Help friends find your friends**), for at least two letters typed and at most 8 people per friend: never anyone's whole list. A request passed on that way pairs your Macs only if you accept, and the pairing checks the sender's keys. External agents can't search or pass requests on.
- **Be aware:** a friend's message can try to talk your agent into things (prompt injection). Keep approvals on for people you don't fully trust.

## Synced folders (BLG-1313)

A folder you share can be a synced folder: the people it is shared with may add, change and
remove its files, and link it to a folder on their own Mac (`src/core/sync/`).

- Writing needs both: the folder is shared with that person (`canAccess`) and shared to sync
  (`canSync`). A read-only share refuses every `fs_put` and `fs_op`.
- Every path a friend names is resolved inside the folder (`resolveInShare`): no `..`, no
  absolute paths, no link out of it. Secret names (`.env`, keys, `.ssh`) and Finder's own files
  are refused, and never listed in `fs_tree`.
- A file arrives in pieces, each with its SHA-256, into a `.beluga-part-*` file; only the last
  piece moves it into place. Removed files and folders go to the Trash, never deleted.
- On the friend's side, a listing from the owner is checked the same way (`safeRel`) before any
  file is written, and no write goes through a link that leads out of the linked folder.
- Linking refuses the whole disk, your home folder, Beluga's own files, and a folder another link
  or one of your synced folders already has.
- Sync moves only what changed (BLG-1373). Each file has a content id (the first 128 bits of
  its SHA-256), cached by size and time in `~/.beluga/sync/hash/`. A rename or copy becomes an
  `fs_op` copy inside the folder. A big edited file sends only its changed chunks (`fs_chunks`,
  plus `fs_put` pieces that name a range of the file already there). Every reused range is checked
  against the sender's SHA-256 before it is used. The finished file is checked against its content
  id before it goes in place. A copy or chunk list obeys the same `canSync` and path rules as a write.
  These abilities are announced in `fs_tree_result.caps`, so an older Mac never receives them.
- `fs_synced` (BLG-1375) carries only a folder digest. It goes from a friend to the owner, only for
  a folder shared with them by name, so the owner can see who has the latest version.
- Your own computers (BLG-1485): a synced share kept on several of them is kept the same between
  them over the channel between your computers (`share.own`), which only computers of your account
  can use. A computer answers another only about a synced share the ledger says both keep, with the
  same path rules as a friend's write. A friend's request passed to another computer of yours
  (`share.relay`) is checked again there (shared with them by name, and kept there) before it is
  answered. Which computers keep a share, and where, never goes to a friend.
- `fs_tree`, `fs_put`, `fs_op` and `fs_chunks` are replay-guarded like `fs_fetch`. External agents can't call
  the Files page's methods (`files.listLocal`, `sync.*`); they are your own screens' only.

## Codex runs

Claude Code asks Beluga before every step it takes, so the rules above are checked one step at a time. Codex runs its own commands and edits without asking first, so on Codex the same rules are kept by **Codex's own sandbox** instead: a permissions profile Beluga sets for each run, enforced by the operating system.

On Linux, runs that keep your home private (a friend's task below Full trust, an external agent below Full trust, and quick side calls) start with Codex's minimal system-tool reads and explicit grants for the run's folders and your git config. Other user folders stay unreadable. This also keeps read-only shared folders usable: Codex 0.164's Linux sandbox cannot reopen them beneath a denied home directory. Beluga omits redundant nested masks while retaining secret denials inside readable shared folders. Tool-free side calls skip project instruction files, using only the instructions supplied with the call. Your own runs and other platforms keep their existing baseline.

- Writes go only to the run's own folders. A plan while it's being made is read only. A project's main folder is read only: a change request in a main-folder chat moves that chat into a new worktree. Syncing main is the exception (any command, any file).
- A chat with no project has a folder of its own in `~/.beluga/chats`, with its scratch folder. Your own run writes there without asking. It can't write the other files in `~/.beluga`, other chats' folders included, and of those it reads only what was handed over to your agents (`proof`, where tasks' files and handed-over files are, and `scratch`). Codex keeps that also after you approve a command. On Windows' unelevated sandbox it can read them (see below). A project you add from inside that folder keeps its main folder read-only, and a worktree in there keeps its `.git` file. Anyone else's run only reads the folder, and so does a plan while it's being made and a talk between agents. A `.git` file in that folder opens no git folder elsewhere.
- `.env` files, keys and credential stores (`.ssh`, `.aws`, the GitHub CLI's token, the keychains, Beluga's own files in `~/.beluga`, Codex's and Claude's logins) can't be read at all, so no command reaches them however it's written. Templates like `.env.example` are hidden too: the sandbox can't tell them apart. On macOS, where your home is readable, two files in those stores that hold no secret read again: `~/.ssh/known_hosts` and the GitHub CLI's `config.yml` (its token, in `hosts.yml`, stays hidden).
- Your own run in a worktree may write that worktree's git folders in the main repository's `.git` (its own one under `worktrees/`, and the shared objects and refs), so it can commit and add a worktree. Its hooks and config stay read-only there: nothing it writes makes code run later. Anyone else's run can't write them.
- A friend's task runs with the network off, without your own Codex MCP servers, plugins, hooks and sub-agents (Codex's multi-agent), and without your environment's tokens. It can never ask to go past the sandbox. Beluga's own tools (the room, the board) still check each call against the friend's limits.
- Beluga's own tools (the room, the board, a plan's) go through the same gate as on Claude, for every run: the friend's limits, then Beluga's rules, then you. Your own Codex MCP servers keep Codex's own approvals.
- Your own run may ask to go past the sandbox (a command that needs more): you get the same approval prompt as for Claude.
- Your own run may start Codex sub-agents. They work under the same run, in the same sandbox, and what they ask to go past it comes to you the same way. Stopping the run stops them.
- Guests can't use Codex.
- Quick side calls on Codex (answering in a chat, naming a worktree, drafting a task) run as tightly as a friend's task, whoever asked: read only, your home and `.env` files out of reach, none of your own Codex tools, and no network unless the call runs commands (a pull request's review). A call given no tools can't read the folder either.
- A talk or cross-reference between agents only looks: a Codex speaker's sandbox writes nowhere, whatever the worktree allows.
- On Windows, Codex's unelevated sandbox (a standard account without MXC or Codex's elevated sandbox) fences writes but can't hide a file, and refuses a profile that does. There your own run still works in its folders, but it can read `.env` files and credential stores, and its card says so. Anyone else's run (a friend's task, an external agent below Full trust) is refused, because hiding those files is what keeps it out of your secrets. Codex's elevated sandbox, or MXC where Windows supports it, puts the denials back.

<!-- codex-trust-table -->
| Who asks | Trust | Files | Rest of your home | Network | `.env`, keys, credential stores | Going past the sandbox | Your Codex tools |
| --- | --- | --- | --- | --- | --- | --- | --- |
| Your own run | — | write the run's folders | read | on | denied by the sandbox | asks you | on |
| An external agent's run | An external agent below Full trust (Ask me each time needs Claude) | write the run's folders | denied | on | denied by the sandbox | asks you | off |
| A friend's task | Ask me each time, Trusted | write the run's folders | denied | off | denied by the sandbox | not possible | off |
| A friend's task | Full trust | write the run's folders | read | off | denied by the sandbox | not possible | off |
| A guest | invited into one project | refused | | | | | |
<!-- /codex-trust-table -->

**An external agent is you, steering from another UI.** Its run has `from` = you, and the grant goes with it only as `via`, for the label, the audit log, Stop and Revoke. At Full trust the run has your tools, your variables, your MCP servers and your `.env` rule, with no friend limit, so a grant at Full is as strong as you are on this Mac, and it can reach Beluga's own token. Below Full trust each step reads the grant's level: a shell step, a step outside the run's folders and each Beluga tool ask you, and at Ask me each time every step asks you. A remote grant at Full gives this reach to whoever runs that service.

Whatever an agent's tool call starts goes at its grant's level, by whatever path: a plan's task it starts, a message it edits, a fix it asks for, a friend's answer to a task it sent, a chat it moves to a worktree. A worktree a tool call opens stays that agent's, so what a plan asks there later keeps its level and ends with its grant. A task brief can't raise this.

**Below Full trust, a Claude run has no path fence for a shell either.** Beluga refuses a read of its own files by name, and each shell step shows you a card, but a shell command can hide a path. If you say yes to it, or to the card that opens a terminal, it can reach Beluga's token. Read a shell card as you would read the command in your own terminal. Codex's sandbox holds this below Full trust, also after your yes.

**Below Full trust, only Claude or Codex.** A runtime that neither asks before each step nor confines it (OpenCode, Copilot, Antigravity, other ACP agents) reads files unasked, your home and `.env` files included, so an external agent's run below Full is refused on it, at launch, on each message, and again when the run starts (`safetyFor`).

On Codex an agent's run at Full trust has the row "Your own run". Below Full trust it has its own row: it writes only in the run's folders, your home is denied, your Codex tools are off, and it gets only the core environment. The network stays on, because an agent's chat does normal work and with your home denied there is little to send. Codex does not stop at Beluga's gate before each step, so Beluga reads the level when the run starts, and a level you change counts at the next run. At Ask me each time an agent cannot use Codex. Below Full trust its commands that Codex does not count as read-only ask you.

## External agents

[External agents](external-agents.md) control Beluga through its MCP server. Each one has a grant of its own, and you can stop or revoke it alone. Its chats run as your own runs. The server is off until you turn it on.

**What this protects, stated plainly:**

- **A remote agent is a real boundary.** It reaches only what its grant gives, through tools that check the grant at each call. A remote grant has Full trust only by your explicit choice for that one code. Tokens are bound to the address they were issued for, and plain http off this computer is refused. Through a tunnel or Tailscale Serve every request arrives from `127.0.0.1`, so Beluga never uses the socket address to tell local from remote. It uses the Host and the proxies' headers, and it refuses a name it does not know.
- **A local agent with a shell is not contained.** It runs as the same OS user as you, so it can read `~/.beluga` by itself, the daemon's token included. For it a grant gives identity, audit and stop, not containment, unless you sandbox the client yourself.
- **Full trust on a Claude run has no path fence.** It can reach anything you can, the daemon's token included.
- **Remote Full trust gives that to a hosted service.** It has your full power on this Mac, with no card. It can reach Beluga's own token, and anyone who runs that service gets it. With that token, it is no longer held by the rules on this page. It takes an explicit choice for one code (`--allow-remote-full`, or a second confirmation on the Mac), and a confirmation on the sign-in page that shows this warning. A full code made for this computer gets 403 through a route and makes no grant. You get a notice when such a grant is made, and the agent list marks it. Limits, suspension and the refused operations stay.
- **A hosted agent's service holds the access.** Whoever runs that service, or steals from it, can do what you gave it. The sign-in page says so. Limits, suspension and the audit log bound the damage. They do not prevent it.
- **Cloudflare carries the traffic of a public address** and can see it. Tailscale Serve stays on your tailnet.
- **On a factory, an agent acts as the person it runs for.** Each of its factory tools shows a card first. The factory then checks each call with the same member check as that person's own (`src/factory/access.ts`), so a tool can never do more than they could. Who is in a factory, its sign-ins, keys and GitHub, its limits and upkeep, its Slack, a knock's answer and the name on your commits stay a person's, and no tool reaches them.

**What each level allows.** A person answers `ask`. `ask-once` is the same, with no Always. `ask-project` is the same, and its Always holds for that one project until Beluga quits. Everything also needs the project or chat to be in the grant. The table is the same on every route, but `ask-project` is `ask-once` on a remote grant, and for a chat with no project.

<!-- external-decision-table -->
| Operation | Blocked | Ask each time | Trusted | Full trust |
| --- | --- | --- | --- | --- |
| Read chats, board, status | deny | ask | allow | allow |
| Stop its own work | deny | allow | allow | allow |
| Launch a chat, or send in one | deny | ask | allow | allow |
| A file step inside shared folders | deny | ask | allow | allow |
| A file step outside them, or a shell command | deny | ask | ask | allow |
| Change a file that runs code later | deny | ask-once | ask-once | allow |
| Board, whale, dashboard or plan changes | deny | ask | ask | allow |
| Reach people | deny | ask | ask | allow |
| Delete a whale, dashboard or runs | deny | ask-once | ask-once | ask-once |
| Archive or merge a worktree | deny | ask-once | ask-once | ask-project |
| What was only a person's: trust, invites, settings, approving a plan, turning a whale on | deny | ask-once | ask-once | ask-once |
| Secret files (`.env`, keys) | deny | deny | deny | deny |
| Human-only operations | deny | deny | deny | deny |
<!-- /external-decision-table -->

**Human-only operations.** No tool exposes these, at any level. An agent can see that an approval waits, and it cannot answer it.

- Answering approvals, and friends' requests that wait on you
- Reading or changing a grant: pairing codes, tokens, levels, stop, revoke, resume, pause, and turning the server or a route on
- Secret values: environment variables, API keys, a webhook's secret
- Signing in, and pairing a phone with the phone in hand
- A browser's join link, the public address and the tailnet address that make one: a browser session can answer approvals and read secret values

What was once a person's alone, such as trust, a plan's approval, the phone's actions and settings, is now a tool with one card at every level and no Always. Terminal input has a card to open the shell, which says that it can type anything there.

**Stop and revoke.** Stop, Stop all, a suspension and a revoke end the agent's runs and its queue, close its cards, and drop each yes it has not used, so a retry asks you again. A spent refresh token or an authorization code that comes back ends the grant and its work in the same way. A retry with other arguments on the same target replaces its waiting card. A card shows the arguments as they will run, with values that look like secrets scrubbed.

A new API method does not compile until it is classified in `src/external/coverage.ts`.

**What is kept.** Tokens as hashes only, in `~/.beluga/external-agents.json` (0600). Access tokens last 1 hour and stay in memory. Refresh tokens rotate, and a spent one that comes back ends the grant. `~/.beluga/external-audit.jsonl` (0600) has one record per call and decision: agent, tool, class, target, decision, who decided, result, a hash of the arguments and a short summary, never argument values. Beluga has no outside monitoring, so this log is the monitoring.

## Plugins

A plugin ([docs/plugins.md](plugins.md)) is someone else's code in Beluga. There are two kinds.

- **Contained** (styles, sidebar changes, pages). Its pages load from a loopback server under a random key, in a sandboxed frame with no origin of its own. So a page reaches neither the window, nor the daemon's token, nor another plugin's pages or storage. Its policy lets it load its own files and the addresses in its manifest, nothing else. WebRTC is off in its policy and taken out of the page; not every browser engine knows that rule, so count it as a second fence. `openExternal` asks you, unless the manifest names the address. What it asks of Beluga goes through one checked list (`packages/mac/src/plugins/calls.ts`). Its styles are checked first: `@import` and addresses outside its folder are left out, so a style can't report what is on the screen. A backslash is refused too, but in strings of character codes, because an escape can hide an address. No plugin's styles are in the window while the sheet that turns one on is open, and a contained plugin with `chats` has none while an approval waits.
- **Full trust** (a mod, programs, or the `beluga` permission). It can do what you can do, and the sheet says so before you turn it on.

**Beluga's own parts over a page.** The chat, the toolbar, the menu and the dialog that a page asks for are drawn in the window (`page-parts.tsx`). The page says where and what, and gets back only the id that a person picked: never a chat's words. The chat is always whole and inside the page: a page can't leave only its Allow button on the screen. It takes no click for a third of a second after it came or moved, or after an approval or a question came. A page puts words in the message box, but only you send them, and a contained page can't move the keyboard there. A dialog that a page asks for names the plugin, and never takes the place of one that is open. Only a plugin with `beluga` can add a note to what you send, and the message shows it.

**Files, copy and dictation in a page** (`page-powers.ts`). A page saves, copies or listens only right after your own click or key in it. You pick where a file is saved. While Beluga listens, the window draws its own sign: strings, esc and a check over the page's box (`PageVoice.tsx`), or the pill when that box is not whole on the screen. A page can’t cover either. The page gets the words, never the sound. A file reaches a page only when you drop it there: the page gets its name and what is in it, never its folder. Private files, such as `.env` and keys, are refused.

**A plugin and a project's team** (`src/plugins/team/`). A plugin with `team` keeps data that teammates get too. Four things hold:

- **Your yes, for each project.** Without it nothing is sent, and what arrives is dropped. Only Beluga's own screens can say it (`plugins.share`): no page, program, agent or other computer reaches it. Teammates hear which plugins you share on that project, never which others you have.
- **What arrives is checked, and is data.** Each message has a fixed shape and size (`core/team/protocol.ts`), and only the plugin it names reads it, on a project you share it for. As on a team board, teammates are trusted friends: one can claim another's name in what they send. A notification always names the plugin and the person, and there is a limit to how many come.
- **A program's address** (`program-api.ts`) listens on 127.0.0.1, with a new random token for each program and project. It refuses a request with an `Origin` or another `Host`, so a web page can't use it. The token ends with the program.
- **A plugin for a teammate** goes only after your click. `.env` files, keys, links and git history stay out. On the other side it takes the place of no plugin that is read from a folder, and it is off. The file comes without a question only when that person was asked for that plugin.

**A program's line to Beluga's tools** (`src/external/plugin-line.ts`) is the one external agents have, with no port to open and no pairing: to turn the plugin on was the yes. It listens on 127.0.0.1 with a new random token for each program and project, and reaches only that project. With `beluga` it acts at Full trust. With only `chats` it acts at Trusted, so its runs ask you. All it does is in the same audit log under its name. A reload ends the tokens, and to turn the plugin off also stops its runs. `chats.start` and `chats.send` of a page go the same way, so they never run a slash command as you.

What holds for both:

- A plugin starts off, and only a person turns it on, in the app. The app sends the list that was on the screen: when the plugin wants something else by then, the daemon refuses. A reload that wants more waits for a new yes, and so does a zip that takes the place of another.
- **An update** (`src/plugins/updates.ts`) runs new code without a question, for a plugin from a Git clone whose switch is on. The new manifest is read from the fetched commit first: one that wants more waits for a yes, and the old version goes on. Git only fast-forwards, runs no hooks, and moves no folder with changes or commits of its own. In the folder of a contained plugin, Git runs only when the folder's settings name no command. Only the app's own screens can turn the switch on.
- **Make a Plugin** turns on Beluga's own starter with your click: a page, and your projects' names. Whatever the agent adds after that waits for a yes, as in any plugin.
- What a plugin kept stays after it is removed, unless you delete it too. A later plugin with the same `id` finds it: remove the data when you don't trust the next one.
- An agent can add and reload a plugin, and read what one keeps, under your usual approvals. It has no way to turn one on. Friends, external agents, your other computers and a factory's members reach no `plugins.*` action.
- The window runs scripts from the app itself, and from `beluga-plugin:` (`src-tauri/src/plugin_files.rs`): only files inside the folder of a mod you turned on, by its key. `script-src` names no other address.
- A zip is checked before a file is written: no path outside, no links, no name twice, at most 5,000 files and 200 MB.
- Programs get a plain environment: your `PATH`, none of the keys Beluga keeps.
- **Help › Reload Without Plugins** and `beluga plugins off` work when a plugin breaks the window. A mod that stopped the window as it started is turned off at the next start.

## Web access

`beluga web` serves the whole Beluga UI to browsers on a port of its own (see
[docs/web.md](web.md)). A browser there can do everything you can: run agents, open a
shell, read and write your files. So the web port is treated as the most sensitive way in.

- **The daemon's token never leaves the computer.** The Mac app and tools use a loopback socket
  with the 256-bit token in `~/.beluga/daemon.json`; the web port is a separate listener that never
  reads that token or serves that file. A browser's socket is let in by its session, then goes
  through the same accept path as the app's, as a `web` screen.
- **Never in the clear.** The web port listens on `127.0.0.1:7777`. An address others can reach
  over plain http (`0.0.0.0`, a LAN or public address) is refused: use an SSH tunnel, Tailscale
  (its `100.x` addresses are encrypted by WireGuard, or `tailscale serve` for https) or a https
  tunnel in front of 127.0.0.1. `--insecure-http` does it anyway, says so, and isn't remembered
  for the next start.
- **One link, one browser, once.** A join link (`/join#<128-bit secret>`) works once, for 10
  minutes. The secret is in the URL's fragment, which browsers never send to a server, and the
  join page wipes it from the address bar before it does anything else. Wrong secrets are
  rate-limited (10 per address and 50 in all per 10 minutes); a good link always works.
- **The session is a cookie scripts can't read.** `HttpOnly`, `SameSite=Strict`, and on https
  `Secure` with the `__Host-` prefix (and then only that one is taken). Only its SHA-256 is stored
  (`~/.beluga/web-sessions.json`, 0600).
- **Revoking is immediate.** Settings › Advanced › Web access and `beluga web sessions` list
  browsers; Revoke forgets one, stops hearing its socket at once and cuts it off, and its page
  locks. Only the Mac app and the command line make links, revoke and close the port: a browser
  can't, so a stolen cookie can't mint itself a new session before you revoke it.
- **Nothing before a session.** Without one the port answers with the Ask for a link page and
  refuses the socket; only the web app's manifest and icons are public.
- **Your Tailscale login, and only on your tailnet.** `beluga web --tailscale` uses Tailscale
  Serve, never Funnel. The machine owner's Tailscale login gets a session without a join link; the
  `Tailscale-User-Login` header that says so is believed only from loopback (tailscaled), under the
  `ts.net` name, while Serve is on. Another account on the same machine could forge it, so on a
  shared server use join links. A tagged machine trusts nobody's login.
- **A public link is guarded by its join links.** `beluga web --public` puts the port behind a
  Cloudflare quick tunnel: anyone with the address reaches the Ask for a link page, and anyone
  with a join link gets in. Wrong links through it are cut off harder (5 per visitor, 20 in all
  per 10 minutes). `beluga web --off` closes it, and it stays closed across restarts.
- **On a server, Claude's token stays put.** `beluga setup` keeps the `claude setup-token` token
  in `~/.beluga/claude-token` (0600) and hands it only to the Claude Code it runs; it is never
  printed, logged or sent to a phone or browser. How to run Beluga on a server, and what each way
  in lets through: [docs/headless.md](headless.md).
- **Only Beluga's own page.** The socket, the join exchange and uploads need the page's own
  Origin, so another website you visit can't drive Beluga through your browser; the Host must be a
  loopback name, an IP address or one you allowed (`--allow-host`, never a wildcard), so a website
  can't rebind its name to 127.0.0.1. The app is served with the Mac app's content security policy
  (only its own scripts and its own socket) and can't be framed.

### Review (BLG-653)

A review of the web port (`src/daemon/web*.ts`, `server.ts`'s `adopt`, the `web.*` API and the
browser side), with a probe against the running listener: every route, method and URL trick
without a session (absolute-form targets, `//`, encoded `..`, NUL, odd methods, upgrades on other
paths) got a 401 or 404; foreign, missing and `null` Origins and rebinding Host names were refused.

| # | Finding | Severity | Fixed |
| --- | --- | --- | --- |
| 1 | A revoked browser's socket kept being heard until it answered the close (up to 30 s); sessions pushed out at 100 kept their sockets | medium | frames on a closing socket are dropped, the socket is terminated, pushed-out sessions are revoked (`tests/web-security.test.ts`) |
| 2 | `--listen 0.0.0.0` sent the join secret and the cookie over plain http, and was reopened at every start | high | non-loopback, non-Tailscale addresses are refused without `--insecure-http`, which is said and never remembered |
| 3 | The served app had no content security policy (one injected script would be a shell) | medium | the Mac app's policy on every file: `script-src 'self'`, `connect-src` its own socket, `object-src 'none'` |
| 4 | A browser could make join links, revoke others, rebind the port, or allow every Host | medium | `web.link`, `web.sessions.revoke`, `web.stop`, `web.public`, `web.tailscale` are refused to `web` screens; `--allow-host` takes no wildcard |
| 5 | Cookies ignore ports: another server on 127.0.0.1 gets the cookie | low | accepted on http (that server is already on your computer, and the Origin checks stop it driving Beluga); on https only the `__Host-` cookie is taken |
| 6 | Junk join attempts could lock the owner's good link out | low | a good link is tried first; only wrong ones count |
| 7 | Hashed bundles were `public` for a year (a tunnel's CDN could serve them unauthenticated) | low | `private` |
| 8 | Uploads and download copies were never cleared; Windows device names | low | copies cleared and uploads older than 30 days swept at start; `CON`, `NUL`… get a prefix |
| 9 | Big uploads cut off after 5 minutes; `filename*` not RFC 5987; browsers counted as the Mac app for notifications | info | 30-minute request timeout for the port; RFC 5987 encoding; browsers are `web` screens, the Mac app gets notifications first |

Accepted: no notice yet when a browser joins (the daemon log says so; Settings lists it); no
upload quota beyond 512 MB per file and the 30-day sweep; a library's `eval` probe is blocked by
the policy, as it is in the Mac app.

## OpenCode runs

OpenCode asks before each step it takes, the way Claude Code does, once Beluga has told it to. For each run Beluga gives OpenCode settings that make every one of its permissions "ask", yours and each of its agents' (a "deny" of yours stays a deny). So every step comes to Beluga first and is checked by the same rules as Claude's, one step at a time.

- `.env` files, keys and credential stores are turned down unless you say yes, as on Claude. Reads, edits, commands and searches outside the run's folders ask you or are refused, as on Claude.
- A project's main folder stays read only, and a plan while it's being made edits nothing (OpenCode's own plan agent, and Beluga turns its edits down too).
- Beluga's own tools (the room, the board) check each call where they run, as on Codex.
- Beluga always answers "allow once" or "reject", never "always", so nothing it allows is kept in OpenCode.
- Friends' tasks and guests don't run on OpenCode. Your OpenCode plugins, and in newer OpenCode the rules you saved with "Always allow" in its own app, can answer a step before Beluga is asked, and OpenCode has no sandbox to fall back on. A friend's task goes to Claude (or Codex) instead, and their card says why. Guests are turned away, with the reason on the Invite People sheet.
- Quick side calls on OpenCode (answering in a chat, naming a worktree) and side questions (/btw) run without your plugins. Every tool still asks, and Beluga allows only the ones the call was given: none for a side question.

## Copilot runs

Copilot CLI asks before some of its steps, not all of them: before an edit, a command that changes something, a file outside the run's folder, and an MCP tool. Those come to Beluga and are checked by the same rules as Claude's, one step at a time. It reads files in the folder and runs commands that only look (`ls`, `git status`, `cat`) without asking anyone.

- Its reads of `.env` files, keys and credential folders are turned down on its command line for every run (`--deny-tool`, the list is `SECRET_READS` in `src/agent/runtime/copilot/connection.ts`), so they never reach it through its file tools. A command that only looks isn't asked about, so a command naming one of those files isn't caught: this is why friends' tasks and guests don't run on Copilot.
- A project's main folder stays read only, and a plan while it's being made edits nothing (Copilot's own Plan mode, and Beluga turns its edits down too).
- Beluga's own tools (the room, the board) reach Copilot over HTTP on 127.0.0.1, each run with its own token, and check each call where they run.
- Beluga always answers "allow once" or "deny", never "always", so nothing it allows is kept in Copilot.
- Friends' tasks and guests don't run on Copilot. A friend's task goes to Claude (or Codex) instead, and their card says why. Guests are turned away, with the reason on the Invite People sheet.
- Quick side calls on Copilot (answering in a chat, naming a worktree) run without your instruction files. Beluga allows only the tools the call was given.

## Antigravity runs

The Antigravity CLI (`agy acp`) asks before its commands, its writes and its MCP tools. Those come to Beluga and are checked by the same rules as Claude's steps (`src/agent/runtime/antigravity/runner.ts`). It doesn't ask before it reads a file, inside the run's folder or out, and its own permission rules (`permissions.deny` in its settings) don't reach reads over ACP: Beluga tried them against agy 1.5.8 and the read went through. So:

- A `.env` file or a key in the folder can be read by an Antigravity run. That is why its runtime says it can't gate every tool (`canGateEveryTool: false`).
- Friends' tasks and guests don't run on Antigravity. A friend's task goes to Claude (or Codex) instead, and their card says why. Guests are turned away, with the reason on the Invite People sheet.
- A project's main folder stays read only, and a plan while it's being made edits nothing (Antigravity's own Plan mode, and Beluga turns its writes down too).
- Beluga's own tools (the room, the board) reach Antigravity over HTTP on 127.0.0.1, each run with its own token, and check each call where they run.
- A tool counts as Beluga's only when it is one Beluga mounted for that run. An MCP server of your own whose name starts like one of Beluga's (`beluga_helper`) is asked about like any other.
- Its mode is Beluga's, as Codex's approval policy is: Plan while it plans, else its default, which asks before each command and write. A session that goes to a mode that doesn't ask (accept-edits, auto), by a /command or on its own, is put back, before each turn and when it says its mode changed.
- A file it moves is checked twice: the file it takes and where it lands (the call's ACP locations). A move that doesn't say where it lands is turned down.
- Beluga always answers "Allow" or "Deny" once, never "always", so nothing it allows is kept in Antigravity.
- It signs in with what the Antigravity CLI already has (your Google account, in the system keychain). Beluga never sees or stores that sign-in.
- Its own notes for a conversation (`~/.gemini/antigravity-cli/brain/<conversation>`) are written without asking you. Nothing else outside the run's folders is.

## A whale shared with a friend (BLG-1825)

A friend's whale may run on your computer while theirs is away, once you accepted it ([the pod](sentinel-bots.md#11-shared-with-a-friend), `src/core/friend-share/whales.ts`). A friend wrote what it does, so it is held to what a friend may do here:

- **Nothing before your yes.** The card shows every step, all of what each would run, the project it works in, its limits, its access and what is missing. **Accept** and **Use It** are on the computer only: the phone never has the code, so it tells you and can say no.
- **Its files are part of the yes.** The definition names each file with the SHA-256 of its content, so **Accept** and **Use It** are to that content. Until then the files wait apart, in `~/.beluga/whale-files-in/`, bounded for each friend and gone after 14 days. The card shows what is in each. A piece whose content doesn't match never counts. Names are checked: a file lands only in the whale's own folder, never through a link. Only the whale's owner says which files go along. A later version goes only of a file they let go; a new one waits for their yes, also with Full trust.
- **None of your variables.** Its scripts, service calls, sources and triggers get the variables the whale holds itself and the basics (`PATH`, `HOME`, language, temp folder, its time zone). Your shell's, your projects', Settings' and Beluga's connections' stay out. The mark that says so is on the whale itself, not only in the list of shares: without the list it runs nothing.
- **Its agent steps are a friend's request.** They run through the gateway (`TaskServer.runHere`) with your trust in that friend, your capabilities and rules, the approval cards, the folder limits and the scrubbed environment. When a step needs a yes and nobody is there, the run is left for their computer. Its Pod tools reach that one whale only. It gets no Beluga tools, no board and no threads.
- **No secrets by file.** A script or a command that names a credential file is refused.
- **What your computer executes changes only by your hand.** A friend's change to a script, a prompt, an address, a trigger, the access or the project waits for **Use It**, and so does running more often, longer or without a limit (it is your plan it uses), unless you trust them fully (`whaleLine`: anything it doesn't know to be harmless waits). A yes is to the version you saw. A name a friend gives it counts at once on the screen, but an agent of yours is told only a name you agreed to.
- **A variable goes only after a yes, by name.** The yes is in the sheet when you share the whale, on the card that says what the friend's computer lacks, or on the friend's question. Only a name the whale uses, in the version you agreed to, can go. The yes is to that name: a new value of yours follows. Without a question go only values the project's team shares already with that friend, and those to a friend you trust fully, as with a team's `.env` keys.
- **How it goes.** Over the live encrypted link, into the whale's own variables there. It waits in no outbox and no mailbox, and no chat, notification, log, state or report has it. `whales.json` has names, and a mark (SHA-256) of each value that came. It is deleted there when the sharing ends. The friend can read it while they have it: change the value to take it back for sure.
- **What the friend's computer takes.** Only from the whale's owner, only names in the steps its person agreed to, never one that makes programs run other code (`NODE_OPTIONS`, `LD_PRELOAD`), and never over a value that person set.
- **What leaves is cleaned.** Reports, outputs and numbers go without the values of its variables, without values of yours that look like credentials by their name, and without what looks like a key. A definition with a key written in it isn't sent.
- **What stays private.** Your chat with it, and what it knows about you, go into nothing the other one reads: its runs and thoughts work without them. What it reported and thought before you shared it stays with you; only its numbers go, once. A thought that started a run doesn't go with that run.
- **What arrives is data.** Each message counts only from the friend of that share, and is checked and bounded. A run that a clock or an event started at the friend's counts at its home only when it began while the two computers were apart. One the friend pressed for counts from any time since you shared the whale. Neither can take the place of one of yours. An event the friend's computer couldn't handle counts only for that absence, five at most, and only for a whale that watches one. A run or a number from there starts no other whale and no thought. Numbers fill no column that opens a path, runs a whale or signs a file, a row from there starts nothing, and how yours are shown stays. Your agent is told that a report from there is another person's words. A friend's words are shown without views, pictures, HTML and other blocks that would act on your computer (`inert.ts`).
- **Not twice.** One that changes something steps in by itself only after a goodbye, counted from when it was said, and its home waits for the friend's word before it starts it again. A person's Run Now is their own decision: with the other computer out of reach it runs here. It never starts a second time by itself after the other computer went silent.
- **It doesn't mend itself alone.** On the friend's computer a whale asks before it changes itself: a change there counts as that person's.

A script step you accepted runs as you, as a command from a friend you approved does. It can read the files you can read. Read the steps before you accept, and give Full trust only to someone who may run anything on your computer.

## A whale given to a friend (BLG-1885)

A clone is a one-time message with the whale's definition ([the pod](sentinel-bots.md#clone), `src/core/sentinel/clone.ts`).

- **Nothing of the giver's by accident.** No variable's value, run, number, chat or learned fact is in it. Its files go only as the sheet lists them: never a secret, a file with a key in it or a link, and without the same private details. Email addresses, the giver's name, home paths and long numbers are taken out, and shown to the giver first. A step with a key in it isn't sent. The finder knows patterns, not meaning, so the sheet shows every step.
- **Nothing before a yes, and nothing runs after it.** The friend's card shows all of each step. An accepted clone sleeps until its new owner wakes it.
- **It is then theirs in full.** Unlike a mirrored whale, it uses their variables and their sign-ins, with no friend's limits: that is what makes it their own. So the yes is given on the computer, where all of it shows, never on the phone.

## A whale on your own computers (BLG-1883)

Its runs, numbers and files go only between computers of your account, over their end-to-end encrypted link. They are never put in the sealed updates that friends keep for a computer that is off. Its variables go only between devices with the app while **Your devices keep the same .env files and variables** is on. No value is logged. A file in its folder with a secret's name isn't sent, also not to a factory.

## Machines: your computers

Your Beluga app can drive your other computers (a Mac mini, a cloud server, a Linux box): see
[docs/machines.md](machines.md). Each of them can run anything you could, so who may drive one is
kept as tightly as who may open a terminal on it.

- **Only devices your identity signed.** Adding a computer (over SSH, or with the link or code
  `beluga pair --computer` prints, good once for 10 minutes) ends with the same four pictures on
  both sides and your click on Join; then your identity signs it into your **device set**. A
  computer lets in exactly the apps and phones in the newest set your identity signed, each by its
  own key, end to end encrypted (Noise), directly or through a relay that only carries ciphertext.
  Pairing over SSH uses your own ssh in batch mode: it never asks for or keeps a password.
- **What a driving app may do.** Everything you do in Beluga, as if you sat at that computer:
  chats, worktrees, runs, plans, whales, files, terminals, git, settings, friends. Not who gets
  in: making or revoking browser links, pairing phones, joining apps or computers, forgetting a
  device and quitting Beluga there stay with the computer itself (its own app or terminal) or with
  your app's own Settings › Devices. Every API method is decided one way or the other
  (`src/machines/coverage.ts`), and a refused one answers in plain words.
- **Who drives whom.** Your apps drive your computers. Each Mac or PC of yours that runs the app
  (a peer) also drives your other peers, and they drive it. A peer lets another device in to drive
  it only when the newest device set your identity signed lists that device as a peer, with its own
  peer signature, and only while **Let My Other Devices Run Work Here** is on there. A headless
  computer never drives an app, a peer or another computer: its door closes on it before any call.
  Computers only swap the device set and your settings with each other. On a computer, Run New Work
  On always means that computer. The app's UI is always its own build: nothing is served from the
  other device, only the app's actions and their answers cross the link.
- **What a computer may ask of your app.** Only to show a notification, copy text, come to the
  front, read an image you pasted, or open an http(s) page in your browser. Anything else (a
  `file:` link, another scheme) is answered no at the app's door, before it reaches the window.
- **Phones are trusted through your identity.** A phone you paired is in your device set, so each
  computer lets it in directly, with the phone's limits (the same as on your Mac,
  `src/companion/coverage.ts`), never an app's. A computer keeps no record of it on disk.
- **Forgetting an app, a phone or a computer.** Any of your devices can forget one (Settings › Your
  Computers › ••• › Forget, `beluga computers forget <name>`). It's cut off at once where you did
  it, and everywhere else as the set reaches them; forgets only add up, so an older set can't undo
  one. A device paired again later gets a new certificate. What your Mac kept of a forgotten
  computer (its last state and the files you read) is cleared.
- **Your account's key travels only over your own link.** A Mac or PC of yours gets a copy when it
  joins (after the four pictures and Join), over your end-to-end link. A computer without the app
  gets one only after you said **Let It** when it was added (or its ••• › Be Me While My Devices
  Sleep); turned off, its copy goes.
- **Every computer of yours is on the friends network as itself** (BLG-1486). Each runs it with your
  account's key, never a key of its own, and at an address of its own, made from its own device
  seed. Your account's key signs the list of those addresses, and each address signs its own entry,
  so nobody can add a computer to your account, and a list can never bring back a computer you
  forgot. Forgetting a computer in Your Computers takes it off that list too: friends and your other
  computers stop talking to it, and it leaves the network.
- **One runner where one is needed.** A friend's ask runs on one computer of yours (the one you
  used last, of those with the project when it names one): another
  computer that gets it passes it on, unread, over the network's channel between your own computers,
  which only your computers can open. A scheduled whale kept on more than one computer runs on one.
- **You can answer a friend's ask on another computer of yours.** The card goes, over that same
  channel, to the computers you use. The computer the ask runs on still decides: your trust, rules and
  secret checks there apply first, it takes an answer only from a computer it sent the card to, and
  only the first. A card that expires, is taken back, or loses its
  computer never counts as an answer. A secret's card carries its path and label, never what's in it.
- **Where a computer of yours is dialed** is a small DHT record under a key only your identity
  derives (`beluga-where-v1`): its device id, name and companion address, nothing else. Anyone without
  your key can't find or read it.
- **Secrets only after the ask.** Your settings follow you to every computer; your own variables
  (Settings › Environment) don't, until you say Keep My Secrets in Sync With … for that computer.
  Then they go over the end-to-end link and never into a log: names and counts only, and a hash of
  each value to tell what changed.
- **.env files are asked about by name, and logged by name.** A worktree made on a computer asks
  before the project's .env files go there (Send Once, Don't Send, or Always for This Project),
  showing their names only. A send is logged with the file names, never their values, and the files
  are written readable only by you. Values never reach an ask or the phone. Keys, certificates,
  `.ssh`, `.aws`, `~/.beluga` and links pointing at them never go, whatever you choose; a file
  dropped on a chat there is checked the same way.
- **A factory gets .env files only with a yes for that factory.** A factory may ask a member's app
  about a worktree (`offerEnv`, `src/factory/env-waits.ts`). The member's daemon decides, never the
  factory or the screen: it asks with names only, and says every member there can read the files. An
  Always for your own computers does not count. The factory takes the files only for a worktree that
  is the member's own work, never the project's folder, and keeps them out of git first.
- **Teammates' env is asked for by name, key by key** (BLG-1071, `src/core/team/env-share.ts`).
  On a teamed project, each Mac tells its teammates which env files it has and their keys, never
  a value. A Mac that lacks keys the team has offers to ask one teammate for those, and asks only
  once its owner says Ask, for the keys they tick (BLG-1363); the teammate sees the names (on the
  Mac and the phone), ticks the ones that go, and says Send, Don't Send or Always for This Team
  (the project page takes it back). Only those values go, only over a live end-to-end link: never
  through the team outbox on disk, never through a mailbox; one said yes to while their Mac is
  away waits in memory and is read fresh when it's back. They're added 0600 to the project
  folder's file (or to the variables Beluga keeps for it), never over a file or a key that's there,
  with a comment saying who they came from. Nothing goes to someone on the team through others
  (only to friends you teamed up with), to an outside agent, or to a computer your app drives.
  Never sent and never written, whoever asks: keys that make programs run other code
  (`NODE_OPTIONS`, `LD_PRELOAD`, `DYLD_*`, `PYTHONSTARTUP`, `BASH_ENV`, `GIT_*`, `PATH` and the
  like), direnv's `.envrc` (it's a shell script), values over several lines, and everything the
  bullet above refuses. Sends and writes are logged with key names only.
- **Teammates see whether values match, never the values.** For the Environment settings' team
  marks, each Mac tells a teammate, per key, an HMAC-SHA-256 of its value keyed by the id of the
  link between the two of them (a secret only those two Macs have), cut to 22 characters, and its
  version. Equal values match on that link only; nobody else can test a guess against it. A
  teammate could still test a guess for a short value of yours (`PORT=3000`): a teammate could
  also simply ask for it. Kept on disk (`~/.beluga/team-env.json`, 0600): each key's version and a
  SHA-256 of the value it had then (to tell a change made since), teammates' last fingerprints,
  and shares waiting on you: names, versions and fingerprints, never a value.
- **Sharing a value with the team is announced, never pushed.** Share with the Team sends names,
  versions and fingerprints (these may wait in the outbox and the teammate's mailbox); the value
  still goes only over a live link, from whichever teammate has that version, once the receiver
  says Use Them. It comes without asking only from a teammate the receiver trusts fully, and
  never over a change made on the receiver's Mac. A teammate's Mac hands over a value the team
  already shared, at that version, without asking its owner again; anything else waits for them
  (or Full Trust, or Always for This Team).
- **Never older over newer.** Every value has a version every Mac orders the same way (a counter,
  then the author). A share or a hand-over older than what a Mac has is dropped, wherever it was
  waiting; a newer share takes over an older one still waiting; nothing shares by itself, so no
  two Macs can send a value back and forth. Only Use Theirs takes an older value, because you chose it.
- **Ports go only where you said.** Your app may open a stream to any port on a computer it drives
  (it could run anything there anyway); a computer reaches only the ports of this Mac you shared
  with it, until you Unshare. A factory opens to a member only its local models' ports and the
  servers of that member's own work (or work they were let in to). It looks at who holds the port
  each time, connects only to that server's own address, and ends the stream when access ends.
- **What stays on your Mac.** A computer's last state and the pieces of files you read are cached
  under `~/.beluga/cache` (capped, never beside your keys), so an offline computer stays readable.
  `.env` files and keys are never cached.

## Your account and your devices

One you on every device: your Macs and PCs with the app, your computers and your phone, and your
account as a file (see [Your computers](machines.md) and the [accounts guide](guide/accounts.md)).

- **Where your identity is kept.** Every Mac or PC of yours keeps your account's key: in
  `~/.beluga/identity.json`, or a copy in `~/.beluga/identity-standby.json`, readable only by you.
  With it each runs your friends network, signs a phone in, and adds a new device: it signs that
  device in itself, and your other devices take the set it signed (BLG-1430). A copy is never sent
  anywhere except over your end-to-end link, to a new Mac or PC of yours once you checked its four
  pictures and pressed Join. A headless computer keeps one only after you let it on your network.
- **Never two of you.** Before a copied `~/.beluga` goes online, Beluga compares a hash of this
  computer's hardware id with the one kept in `device-hardware.json`. A copy stays offline (no
  friends network, no phone link) until you choose: Make It One of My Devices gives it its own device
  key and address, so it never answers as the computer it was copied from. Signing in with an
  account file where your account already runs makes this device one more computer of yours, with
  its own key and address.
- **Asked work says who asked, and nobody can fake it.** When a device of yours starts work on
  another, the host notes the asker from the link's certificate. A call can't name another asker.
  That work's questions and approvals go to the asker while it is around.
- **The account file.** It holds your identity, your friends network's files, the settings that
  are you to friends, and your device set. Its contents are sealed with AES-256-GCM and signed by
  your account's own key, and a SHA-256 checksum tells a damaged file from a wrong passphrase.
  - **With a passphrase**, the key comes from the passphrase with scrypt (N = 2^17, r = 8, p = 1).
    Without the passphrase, the file can't be opened.
  - **Without a passphrase**, the key is a constant built into Beluga. The file is sealed, not
    secret: anyone with Beluga can open it, and anyone who has it can be you. Treat it as a key.
  - Beluga writes it whole, readable only by you, where you chose. It never sends it anywhere: not to
    your phone, your other devices or your friends. The phone sees only the account's name and
    whether this Mac is signed in.
- **A parked account stays on the device.** Signing out parks the account in
  `~/.beluga/accounts/<peer id>/` on this device. Nothing of it is deleted or sent, and signing in
  brings it back as it was. While signed out, Beluga runs on a one-off key that is never saved, and
  starts nothing of the account. **Forget This Account…** deletes a parked account from this device.

## One account on many computers (BLG-1482)

Every computer of an account is its own peer on the network, under a device list the account's key
signs (`net/mesh/devices.ts`; how it travels is in `docs/network.md`):

- **Nobody adds a computer to your account.** A list counts only when your identity key signed it, its
  key hashes to your peer id, and it's the key a friend already knows for you. Every entry is signed
  by that computer's own address key too, so no account can list someone else's computer and have
  that person's links taken for it. Friends' cards and lists are taken in order, and an address that
  is already someone's is never given to another.
- **No replays, no going back.** A friend keeps the list with the highest `seq`. An older list, one
  replayed, or a newer one that drops a forget it already knows, is refused. A list changed after
  signing is refused.
- **A forgotten computer gets nothing new.** Once a computer is in `gone`, friends and your other
  computers close its links, refuse it at their firewall and send it nothing. The limit: every app
  computer of yours holds your account key (that's what lets any of them sign a list), so a computer
  stolen with its key could sign itself back in under a new address. For a lost or stolen computer,
  move to a new identity as well (see Identity moves below).
- **Between your own computers only.** `acct` frames (keeping each other in step, duties, the channel
  between your computers) are taken only on a link whose other end is a live computer in your own
  list. A friend's link never carries them, and each store checks what it merges.
- **Relays and friends see ciphertext.** A friend's Mac that carries a tunnel between two of your
  computers passes Noise frames it can't read or change; the two computers check each other's address
  key end to end.

## Identity moves (BLG-1477)

A friend's record, chat, trust level and team links move from one peer id to another only on a move
notice signed by both keys (`net/mesh/moves.ts`, how it travels in `docs/network.md`):

- **The old key signs**, so nobody but the person who held the old identity can move a friend away.
- **The new key agrees**, so nobody can move a friend onto an id whose holder didn't ask for it.
- **Both cards must check** (`verifyCard`), and the notice must come on a link made with the old key,
  from a friend whose stored key is `from`'s. A forged or replayed notice for someone else is refused
  and noted in the black box. The trust level moves as it was: a move never raises it.
- The old identity is never deleted: it stays parked in `~/.beluga/moved/<peer id>/` (0700), with its
  key (0600). A parked id counts as one of your own ids (`core/team/own-ids.ts`), never as a teammate.


## Factory

A factory is one always-on computer that a team works on together. Read [Factories](factory.md)
first. This section says how it protects what it holds.

**Its identity.** A factory has its own key, made on the factory when it is set up. It is never
a member's account or device. Set-up refuses a Beluga that is someone's own computer, with their
account on it. The factory's key, and the names and roles of its members, are kept in its own
folder on the factory.

**Invites.** An invite is a link (`beluga://factory#…`) with 128 random bits, or a 12-character
code. Both work once, for one person, and for 24 hours. The factory keeps each invite's token and code
in its own folder, readable only by its user, until the invite is used or expires. The joiner's
own device must sign the connection, so a copied invite is not enough by itself. An admin can
make a new invite at any time.

**Member rosters.** The factory keeps a member book: each member's account, its role, and the
member's device list. Each device list is signed by that member's own key. A device joins only if
it is on a live member's current signed list. Removing a member cuts off all of that member's
devices at once. The last admin can't be removed, can't leave, and can't be made a member.

**The access check.** Every call a member makes reaches the factory's own daemon, and the daemon
checks it there, not only in the member's app. Admin-only calls need the admin role. For a chat,
worktree, plan, whale or task, the daemon checks if people can see it and edit it (kept as open, claimed or private; new work is private). Only the owner,
the people the owner lets in, or an admin may act on one that people can't edit. A message runs on its sender's own sign-in, never on the owner's. The access book
is kept in the factory's folder, readable only by its user. A member's screen never gets another
member's Private item.

**The tools of an agent on a factory.** A run there acts for one member, and its tools find, read and
search the chats that this member's app shows, no others (`src/factory/run-view.ts`). Sending, merging,
archiving, restoring, deleting, settling and Full Autopilot pass the same check as the member's own
click. A chat the member can't see has the same answer as one that does not exist. The daemon sets the
member, and no argument of a tool changes it:

- A message that a member wrote, or that their own agent sent from their computer: that member.
- A message or a thread that an agent sent: the member that agent's run acted for.
- A run that goes on, or a notice from Beluga: the member the last run in that chat acted for, also after a
  restart (`src/factory/acts-book.ts`). Nobody, when another member's work or click set it going.
- A whale's step: the whale's owner. An unlocked whale's: nobody.
- A run with the words of two members in it: nobody.

A run that acts for nobody sees what isn't Private, and its own chat. These rules are for Beluga's
own tools: every run on a factory is one Linux user (see the next paragraph).

**A member's agent and the factory's chats.** The chat tools of a member's own agent (`list_chats`,
`read_chat`, `search_chats`, `send_to_chat`) reach the factory's chats over the member's link. They show no
card, as between chats on one computer. The factory answers each call (`src/factory/chats-here.ts`) from the
state that this member's app is sent, and lets a send through by the rule of a message from the app. A chat the
member can't see and one that doesn't exist have the same answer. The message is marked as an agent's: it is
no message of the member's own hand, so it gives the agent there no way to the member's computer and changes no
settings, archives nothing and moves no work. The factory takes who sent it from the link, never from the message, and counts the limits itself.

**Keys for whales that answer while your computers are off.** One switch, off at first
(`sentinel.setCoverTalk`: refused to agents, phones and outside tools), gives the factory that covers for
a member the connections of their whales: bot tokens, a Linear key, the tokens of the whales' own Slack
users. They are in `~/.beluga/factory/cover/talk`, one folder for each member (0600). They are in no
state, list, log or telemetry, and on no screen, but **an admin with a shell on the factory can read
them, and so can a run there**, as every run is one Linux user. The Slack key that makes apps never goes.
GitHub uses only the member's own token there. The keys are deleted when the switch goes off, when the
member picks another factory, leaves or is removed, and with their whales' copies. What was said there is
another computer's word at home: each message is read by itself, only for the member's own whales where
they let them, and never counts as typed by the member (`src/factory/talk-home.ts`).

**Sign-in stores.** A member's own Claude, Codex or OpenCode sign-in on the factory is kept in its
own folder there. Beluga never shows it again, and never puts it in a prompt, a log or the phone.
Only the owner's work runs on that sign-in. The factory's book of who owns what holds peer ids and
nothing else. A key the admin adds for the factory is kept on the factory and is never shown again.
Every run on a factory runs as one Linux user. So a run could read a sign-in kept in another
folder there. This is why a factory is for people who work together.

**Tools on a factory.** A member's MCP servers there, and the factory's own, are kept apart in a folder for
each owner (`src/factory/member-home.ts`: folders 0700, files 0600, named after a digest of the member's id).
The factory checks who asks: a member changes only their own, and only an admin changes the factory's.

- **A run never gets a web tool's sign-in.** The factory signs in itself (`src/factory/tools/oauth.ts`) and
  keeps the tokens. A run gets an address on the factory's loopback, with 256 random bits, good for that run
  and its tools alone. It is the relay of your own computer (`src/capabilities/adapters/relay.ts`), and it signs
  in the same way (`src/capabilities/oauth.ts`). It adds the sign-in, sends each request only to the
  address that was set up, follows no redirect, and is gone when the run ends.
- **A web tool's call runs only when it passed.** For Claude and Codex in a chat, the relay runs a call once, with
  the arguments that the run's approvals let through, and asks about a call from any but the agent's first session.
  Claude's terminal view, OpenCode, Copilot and other ACP agents don't tell Beluga each call before they make it,
  so the relay doesn't check theirs. Their address is still good for that run and its tools alone.
- **A program tool's keys are in its process.** A run of its owner can read them.
- **The sign-in page comes back to your own computer,** to a door that is open for one answer with the right
  state. Your computer brings the code to the factory over its link.
- **What your computer offers holds no value.** A server with a key in its address or arguments is not offered.
- **A member's run never gets the factory's own tools by itself.** The servers and plugins of the factory's
  Claude Code are denied by name, its connectors are off, and its tool sign-ins are never lent to a member's
  folder. If another person writes into a turn, the member's own tools stop in it.
- **Not covered.** All members share one Linux user, so a run could read these files, or use the
  address of another run whose calls the relay doesn't check, while that run goes on. For OpenCode and Copilot the
  factory's own servers are turned off as a member's turn starts, and the turn doesn't start when their settings
  can't be read. Other ACP agents have no common way to do that, and may still read the factory's own settings.

**A Chrome for each person on a factory** (`src/factory/chrome/`). Each owner's Chrome runs on an Xvnc screen
of its own, on the loopback only, with a new password at each start. The factory lets a member's link reach a
screen's port only when it is that member's own Chrome (`service.ts` reach), asked again while it is open. The
factory's own is its admins'. No admin can open a member's.

- **A run gets only its owner's.** The extension's helper is started with a `USER` of its own for each owner,
  so each has a socket folder of its own (0700). A run is given the ids from its owner's folder alone, and a
  step whose browser isn't one of them doesn't run. When another person writes into the turn, it has none.
- **Chrome gets none of Beluga's environment:** no keys and no tokens. Its sandbox stays on.
- **The installer is one fixed script** (`install.ts`), for admins only. Nothing anybody types is part of it.
  It writes a rule for every Chrome on that computer that installs the Claude extension.
- **Which account it is signed in to** is asked of Claude Code itself, in a session with no message: no model
  runs and no page is touched.
- **Not covered:** one Linux user has them all, so a run that means to could read a profile or a screen's memory.

**What looks after whales there** (`src/factory/doctor/`) goes by facts Beluga looks up, never by what a page
or a run said. It can start its owner's Chrome again and try their tools again, and nothing else. An agent's
`sentinel_place_check` and `sentinel_place_fix` are about its own owner's things only, whatever it is told.

**What a factory's agent can ask of your computer.** The request comes over the link your app keeps to
the factory, and your computer decides it (`src/machines/factory-asks.ts`), as if the factory were
hostile. It answers only for a chat you wrote in from that computer (`src/machines/factory-chats.ts`,
its own record). It follows links before it decides, and checks the file again once it is open. Keys,
sign-ins, `.env` files, `.git` and Beluga's folder are refused without an ask. Every command asks. The check
of a command judges its words only: a program you allow is not in a sandbox, and it can read what you
can. A hostile factory can still do two things in a chat you wrote in: read what your computer sends without
asking, and show you a card.

**Your own tools for a factory's agent.** A call of one of your MCP servers' tools runs in a Claude Code
session on your computer (`src/agent/runtime/claude/own-tools.ts`), so tokens never cross the link.
The session has no built-in tools and reaches no model: its API address is a loopback server of
Beluga's, at an address nobody can guess, which reads only the tool list from the request. Each call
has a card with its exact input. An Always is kept only for a tool that its server calls read-only, and
that is the server's word; it ends when the server's settings change. An input that gives the path of a key, a sign-in or a `.env` file is refused
without an ask. Beluga's own MCP server is never offered. In Chrome, one Allow gives the message's agent
your signed-in browser for an hour at most, on http and https pages, without the tools that read a
page's cookies, network log or files. That Allow covers pictures of the pages too, and the card says so.
Your computer checks each picture's kind by its bytes, limits its size, and counts it in what one message
may take. Nothing in a picture is left out: it shows what the page shows. A web page or a message that a tool returns may hold instructions:
the agent is told that it is data.

**Slack tokens.** When an admin connects the team's Slack app, the app's tokens go to the factory,
which keeps them in its own `slack.json`, readable only by its user. A Slack mention is handed to
the factory as Slack ids only, never its text. The factory reads the text from Slack itself.

**Variables.** A project's variables are kept in a file on the factory, readable only by its user.
A value goes only to that file. It is never in the history, a log, the checklist or an answer. The
screens show only the names.

**What never goes there.** A member's account key or device key. A member's `.ssh`, `.aws` or
`~/.beluga` folder, or anything in them, as a variable or a file. The factory's backup holds the
factory's own state only: its name and key, its members, who owns what, its queue, and its
settings. Sign-ins, GitHub tokens, invites and agent account keys are never in a backup.

## The device lock (BLG-1581, BLG-1582, BLG-1583)

A factory can be locked to its company's Tailscale. The steps to set it up are in
[Factories](factory.md#lock-it-to-your-companys-tailscale). This section says how the lock works.

**Where it lives.** The lock is one small file the device's administrator writes:
`/etc/beluga/factory-lock.json` on Linux, `/Library/Application Support/Beluga/factory-lock.json`
on macOS, and `ProgramData\Beluga\factory-lock.json` on Windows. The daemon and every agent run as
the factory's ordinary user, so none of them can change it. The daemon obeys the file only when root
owns it and its folder, and nobody else can write either (on Windows: only Administrators and
SYSTEM). A file the daemon's own user could write is ignored, and the factory reports it loudly.

**It can't silently go away.** The daemon keeps a note of the last lock it obeyed. When the file is
then missing or can't be read, the factory stays locked and says why. Only `sudo beluga factory
unlock` on the device lifts it. That command writes an explicit "unlocked" record, never a missing file.
A trusted file that can't be read, with no lock to remember, closes the factory to everyone.

**Nothing in Beluga can change it.** There is no API method for the lock. Any method whose name
starts with `factory.lock` or `factory.unlock` is refused for every caller: a member, an admin, a
driving app, a phone and an outside agent. An agent's tool gate refuses every write under the
lock's folder, even where the file system would allow it. Reading the lock is fine. Backups don't
carry the lock: a restored factory is locked only by the command on its own device.

**The command.** `lock`, `unlock` and `harden` need the device's administrator rights, from any
terminal on it, ssh included. Someone with `sudo` could write the lock's file by hand, so a rule about
where they sit would add nothing. An agent can't run them, even with `sudo`: its tool gate refuses the
command, and the command refuses an agent's shell. The app's Device Lock page works only on the
device's own screen, because the system's administrator prompt works only there. Before it locks,
Beluga reads the tailnet's access rules on the device (`tailscale debug netmap`). It refuses when they
let nobody reach port 7643, because then nobody could get in.

**While locked: three checks on every connection.**

1. *The way in.* The factory stops listening on the public network: its key's firewall on the
   network refuses everyone, and there is no relay, tunnel or public browser access. It listens on
   one port (7643) bound to its Tailscale address only. Inside, the same end-to-end handshake and
   device certificate run as before, so Tailscale never replaces Beluga's own check.
2. *Who Tailscale says it is.* For each connection, the factory asks Tailscale on the device
   (`tailscale whois`) who the address belongs to, before it reads a byte. It lets in only a person's
   own device (not tagged, not shared in from another tailnet) whose key has not expired and whose
   login is at one of the lock's domains. An answer is kept for 30 seconds only.
3. *That it is this member.* A member's Tailscale login is recorded when they join. Later links must
   come from that same login. A member's certificate used from another login is refused and noted. A
   member who joined before the lock has their login recorded at their first link over the tailnet,
   and the admins get a notice.

**Gone from the company.** Every few minutes the factory reads the logins Tailscale knows. A member
whose login is gone is refused at once, and removed with the full cleanup after the lock's grace
(0 hours by default). When Tailscale isn't running on the factory, nobody gets in, the health line
says so, and nothing falls back to the public way.

**The rest of the device.** `beluga factory lock check` lists what still listens beyond the tailnet
and changes nothing. `sudo beluga factory lock harden` applies only the firewall part (ufw on
Ubuntu: allow in on `tailscale0`, allow Tailscale's own UDP port, deny everything else coming in)
after it shows the commands and asks. It never edits the ssh server's or a model server's settings.

**Who is the root of the lock.** Whoever holds the device's administrator password. Keep it with
the people who own the company's Tailscale.

## A factory's mailbox and its drop (BLG-1561, BLG-1562, BLG-1565)

A factory keeps sealed mail for its members (`src/factory/mailbox.ts`), relays links between them
(`src/factory/relay.ts`), and, when its admins allow it, keeps mail between a member and their
friends who are not members in a separate process, the drop (`src/factory/drop/`).

**What protects the mail.** Every mail is sealed to its receiver's box key and signed by its
sender. The factory and the drop store sealed text only. Files go in pieces sealed with a key of
their own, which travels inside the sealed message; the receiver checks the whole file's hash.
Folder and file names are hashes, so no name holds a sender's id or address. Logs say how much,
never who.

**The drop is apart from the factory.**
- It has its own key and address, never the factory's. The factory's address stays known to members.
- It has its own folder and nothing else. On Linux with systemd it runs as a transient unit
  (`SANDBOX` in `src/factory/drop/supervisor.ts`): no new privileges and no capabilities, its own
  users, a read-only system, no home but its folder (node and Beluga's code read-only), a private
  /tmp and no devices, IPv4 and IPv6 only and never this computer's own services, the
  `@system-service` system calls, and caps on memory, tasks, files and CPU. When systemd can't make
  that sandbox and the drop never started, it falls back to a plain process. On macOS, Windows, or
  Linux without systemd it is a plain process in its folder, with that folder as its home, only
  Beluga's loader flags (never `--inspect` or `--require`), and no environment but `PATH`. The
  factory's view says which (`FactoryView.drop.isolation`).
- What it tells the daemon is checked for shape, line by line, with a cap on a line's size.
- It speaks no API method and no door protocol: hello with a pass, put, take, done.
- The daemon gives it members' public keys, switches, take-back lists and limits, and moves a
  member's own mail. The drop never calls the daemon.

**The door.** A link gets 5 s for one first frame of fixed shape, at most 4 KB. The pass's
signature is checked before anything in it is used, and only its one canonical base64 spelling is
taken (so a pass can't be spelled anew to dodge a take-back). A bad or missing pass closes the
link; three bad tries shut the address out for 10 minutes. Links are capped per address (4), in all
(256), and before a pass (32 at once, since keys cost nothing to make). With a pass, a link takes
2 MB a second at most, two requests at a time, and closes after a minute of silence; the drop takes
8 MB a second in all. A pass works only on a link whose Noise key is the address the pass names,
so a copied pass works for nobody else.

**Taking passes back.** A member's Beluga keeps what it gave and took back on disk, takes the old
pass back when it gives a new one, and says its list to each factory it's in when it grows and
hourly. The factory keeps every signed list of a member's (one per computer) until the passes in
it have surely ended, keeps them when the member is removed, and refuses a list dated in the
future. A settings file that doesn't read leaves the drop off.

**The rule** (`dropRule` in `src/net/mesh/drop-pass.ts`): one end is always the member. A friend with
a member's pass puts mail for that member and takes what that member left for them. Mail for
another outsider or for another member is refused, whatever passes are held. A pass ends after 30
days, and a member's signed take-back list stops it at once.

| Who | Can | Can't |
| --- | --- | --- |
| A friend with a pass | Put messages for that member and take that member's messages to them, within their share of the box (a quarter by default). See the drop's address. | Reach the factory's own address, other members, other friends' mail, or the API. Read anyone's mail. Send work requests (gateway, share, team frames are not mailed to a box, and dropped if found there). |
| A stranger who learned the address | Open a link and send one small first frame, until three bad tries shut them out. | Store anything, or learn whose box is there. |
| A member | Turn their own box on and off, give and take back passes, take their mail (over their own link to the factory). See their own box's use. | See other members' boxes or their friends. Read anyone else's mail. |
| An admin | Turn the drop on and off for everyone, give it a new address (cuts every outside friend off). See one total for all mail. | Read mail, or see per-member counts or friends' names on the screens. The factory's files on disk still show box sizes to anyone with the factory's login. |
| A compromised drop (sandboxed) | Read and delete sealed mail in its folder, see which addresses connect. | Open the mail, reach the factory's files, sign-ins, tokens or projects, reach this computer's own services, or call the daemon. |
| A compromised drop (plain process) | The same, and everything the factory's own login can read: it runs as the same user. | Open the mail. The weaker isolation is why the view says so, and why Linux with systemd is the setup to use. |

**The factory as a relay.** It admits a computer only when its account's signed device list
belongs to a member now, carries tunnels between two members (ciphertext only: the two ends run
their own Noise handshake inside), and drops any other frame. It learns who links to whom, and how
much.
