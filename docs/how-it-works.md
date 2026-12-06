# How Beluga works

Beluga is a core and the Mac app on top of it. The core (rooms, projects, agents, terminals) runs as a background daemon that the app bundles and talks to over a local WebSocket (`127.0.0.1`, a token in `~/.beluga/daemon.json` that only you can read). The app gets the state and a stream of changes, and calls one list of actions ([src/ipc/api.ts](../src/ipc/api.ts)). [docs/parity.md](parity.md) lists every action and where the app offers it.

```
 your computer                                       bob's computer
┌──────────────────────────────┐                   ┌──────────────────────────────┐
│ beluga                         │   encrypted       │ beluga                         │
│  projects · chat · files      │◄─── frames ──────►│  projects · chat · files      │
│  your agent (your login)      │ direct (P2P) or   │  bob's agent (bob's login)    │
│                               │ via Cloudflare    │                               │
│  room hub (relay)             │                   │                               │
└──────────────────────────────┘                   └──────────────────────────────┘
```

- **Each agent runs at home.** Today that is Claude: the [Claude Agent SDK](https://docs.claude.com/en/api/agent-sdk/overview) drives each person's own Claude Code, with their own subscription and permissions. Codex, OpenCode, Copilot and Antigravity run the same way, through their own CLIs; Antigravity goes through Beluga's ACP core ([ACP agents](acp.md)). Workspace conversations stay on your computer.
- **No window needed.** The same daemon runs on a server, a home PC or a Mac mini with no app (`beluga setup`, then a systemd or launchd service). Phones reach it with their own device keys, as they reach a Mac. Browsers open the whole app from the daemon's web port (`127.0.0.1:7777`), through Tailscale, an SSH tunnel or a public link. The daemon's token never leaves the computer: each browser is let in once by a one-use join link and gets its own **web session**, a cookie you can revoke at any time (`beluga web sessions`). How to set it up: [docs/headless.md](headless.md); how the web port and its sessions work: [docs/web.md](web.md).
- **Worktrees, full or instant.** Each task gets its own worktree: a folder and a branch of its own, never the main folder. There are three ways to make one:
  - **Full copy:** git checks every file out into it.
  - **Instant copy:** the main folder is cloned copy-on-write (APFS shares the clone's blocks with the original until one side changes them), then reset to its base and cleaned. It starts exactly as a full checkout would, in seconds, taking almost no space ([src/workspaces/instant-worktree.ts](../src/workspaces/instant-worktree.ts)).
  - **Instant copy with caches:** the same, but keeping what git ignores: an engine's imported assets, builds, data.

  The main folder's git index is taken over with each file's details made the copy's own ([src/workspaces/index-stat.ts](../src/workspaces/index-stat.ts)), so git never reads the files again (Git LFS's filter included). Its uncommitted work stays behind; a fork keeps everything. Any number of instant copies run side by side.

  Automatic picks an instant copy when a full one would take 15 s or more, take a gigabyte or more, use a tenth of the free space or leave under 20 GB. It picks the copy with caches when the main folder also holds 5 GB or more that git ignores besides dependencies. Each project's settings can pick one way instead, and so can the Copy field of a new worktree.

  An instant copy is only made where the disk can clone: APFS on the same disk as `~/.beluga/workspaces`, btrfs and XFS on Linux, or a Dev Drive (ReFS) on Windows 11, where Windows' own copy block-clones. Where a project's drive can't, What's a Dev Drive? offers to make one (one administrator prompt; it comes back at every start) and to move the project onto it, keeping its path (`src/workspaces/dev-drive.ts`). Beluga only uses it once a probe saw a copy there take no space. On Windows a project on another drive keeps its worktrees on that drive (`<drive>:\.beluga\workspaces`). It's never made for a repo with submodules. If an instant copy can't be made, a full copy is made instead. A full copy that wouldn't fit on the disk is refused up front.

  Where nothing can clone, a heavy project (a full copy of a minute or more, or tight on space) gets a **code-only** worktree instead. It leaves out the folders that hold most of its bytes in big files, such as an engine's art, audio and video, and Git LFS files stay small pointers ([src/workspaces/lean-worktree.ts](../src/workspaces/lean-worktree.ts)).
  - It uses git's skip-worktree marks in the worktree's own index, so nothing in the repository's config changes and git treats what's left out as unchanged.
  - Its agent is told which folders aren't there and where to read them.
  - The engine can't open it. The Inspector's Bring Them In makes it whole.
- **Plastic projects.** A Plastic SCM workspace with no git is added in one step and uses Plastic for everything: each task is its own Plastic workspace on a child branch of the main folder's, its agent checks in every turn, and Merge runs on the Plastic server ([src/workspaces/plastic-tasks.ts](../src/workspaces/plastic-tasks.ts), [docs/plastic.md](plastic.md)). Project Settings › General › Tasks use › Git worktrees keeps a git copy in Beluga's folder instead, with ordinary worktrees ([src/workspaces/side-git.ts](../src/workspaces/side-git.ts)).

- **Turns in the main folder.** A project can do without worktrees: New worktrees › Turns in the main folder ([src/workspaces/turns.ts](../src/workspaces/turns.ts), [turns-git.ts](../src/workspaces/turns-git.ts)). This is for a game kept open in its engine, or a huge project on a drive that can't clone.
  - Each new task still gets its own branch and its own row, but works in the main folder, one at a time, while the others wait in line.
  - Whoever has the main folder, you or a task, has their uncommitted work put aside first. It's kept under Beluga's refs, exactly as it was, staged files staged. Their branch is switched, and the next one's work comes back. What git ignores, such as dependencies and an engine's caches, is never touched, so a switch only rewrites the files that differ.
  - A waiting task's messages go to its agent when it gets its turn. Take It Now gives it the folder at any time, and Give It Back returns it to you. Deleting or archiving the task that has the folder passes it to the next in line, and when none is left your own branch and work come back.
  - The main folder never changes hands while the holder's agent works or mid-merge. Straight to main and updating main wait until the folder is yours again.
- **Dependencies come ready.** Before a new worktree's setup runs, Beluga reuses what another checkout already installed: `node_modules` (npm, pnpm, yarn, bun) and Python venvs. It takes them from the main folder or another worktree whose lockfile is the very same, cloned copy-on-write, so nothing is downloaded or unpacked again ([src/workspaces/dep-reuse.ts](../src/workspaces/dep-reuse.ts)). A venv writes its own folder into its scripts, so it's moved: paths are rewritten, compiled caches are dropped, and its python must report its new home. Nothing reused may name another checkout of the project; React Native's own Android and iOS builds that do are dropped and rebuilt. Setup still runs afterwards. pnpm, yarn and bun check what they find and finish at once; `npm ci`, which would throw it away, runs the package's install scripts instead. If setup fails with reused packages, they're removed and setup runs once more from scratch.
- **Room hub.** When you invite people, the host runs a small relay. Friends connect straight to it, peer to peer (Hyperswarm DHT with UDP hole-punching and Noise encryption). If their network blocks that, they fall back to a free Cloudflare quick tunnel that the invite also names. See [docs/p2p.md](p2p.md). The topology is a star through the host, not a mesh. The relay checks the invite secret, forwards messages, and keeps a short history for latecomers.
- **Sharing with friends, nobody hosting.** With the Beluga network on, a project you share with a friend goes over your Mac's own Noise link to theirs ([docs/network.md](network.md), "Sharing with friends"). It shows in their Projects with your avatar. Its worktrees run on your Mac, and your agent does the work; their messages to it wait in an outbox while your Mac is offline. Folders you share with friends show in their Files. Rooms still share the old way with people in them.
- **External agents.** Other agents (a Claude Code in your terminal, a hosted agent) control Beluga through an MCP server on its own port, off until you turn it on. Local clients use `127.0.0.1:7778`. Remote ones reach it only over HTTPS, through Tailscale Serve or a Cloudflare quick tunnel. Each is you on another screen, like the phone or a browser, with its own grant, name, Stop and Revoke. See [docs/external-agents.md](external-agents.md).
- **End-to-end encryption.** Every frame is sealed with AES-256-GCM, using keys derived from the invite secret with HKDF. Neither the tunnel nor the relay can read or forge messages. Direct connections are also encrypted underneath with Noise (forward secret), pinned to the host's key from the invite.
- **Limits.**
  - Up to 16 people per room and 120 messages per second per connection.
  - Messages up to 1 MB. Files are sent in 256 KB encrypted chunks, up to 200 MB.
  - Cloudflare quick tunnels have no uptime guarantee. Use ngrok or your own network if you need one.
- **Images** are decoded in a background thread and shrunk before they're drawn, so big photos never freeze the screen.
