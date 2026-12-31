# Antigravity

Beluga can run [Antigravity](https://antigravity.google) as your agent, beside Claude, Codex, OpenCode, Copilot and local models. It's one of your [ACP agents](acp.md): you add it, and only then is it in the agent pickers. It runs the Antigravity CLI (`agy`) you have installed, signed in with your own Google account, on the models your Antigravity plan has: Gemini, and the Claude and GPT-OSS models Antigravity offers.

## Set it up

1. Press **Install Antigravity** in the first-run setup, or in **Settings › Agent › Agents & Accounts**. Beluga runs Google's installer in the background and adds Antigravity to the agent pickers.
2. Google's sign-in opens in your browser by itself. Finish it there and Antigravity shows **Ready**. No browser, or the page doesn't work? Press **Use a Code Instead** and paste the code Google shows.

Not signed in any more? **Sign In** is on its row in Settings, in the agent picker, and on a run that stopped because of it. You need version 1.5 or newer of the Antigravity CLI: an older one has no ACP server (`agy update`).

Make it yours in **Your agent** at the top of Settings › Agent, or pick it for one conversation in the agent picker above the message box. **Remove** (behind •••) takes it out of the pickers again.

A Mac that ran Antigravity before it became an ACP agent (it was your agent, a project's, or a conversation's) has it added already, once.

`BELUGA_AGY_PATH` points Beluga at another `agy`.

## Models

Antigravity is listed with the models your plan has, as `agy models` shows them. Gemini takes a thinking level (Low, Medium, High), picked as its effort. If your plan doesn't have a model you picked, the conversation runs on Antigravity's own model and says so in a line.

A model Google retires leaves the list on its own: Beluga asks Antigravity each time.

## What works

- Worktrees and chats, with steps on the card as they happen: commands, reads, writes, edits, searches, and Beluga's own tools.
- Approvals: Antigravity asks before each command, write and MCP tool, and Beluga asks you when Claude would.
- **Plan** first, then approve: Antigravity's own Plan mode, and Beluga turns its writes down until you approve.
- **Stop**, and **Steer Now**, which stops the turn and answers your message next. Antigravity takes one message at a time, so a message you send while it works waits for its turn.
- **Compact**, picking up a conversation later, and handing a conversation to another agent.
- Pictures in a message.
- Beluga's instructions go into Antigravity's own system prompt, so your rules and its own stay as they are.
- Usage: tokens for each turn, and the context meter. What's left of your Antigravity quota has its own card on the Usage tab, as Antigravity's own quota panel shows it: for each group of models (Gemini Models; Claude and GPT models), the 5-hour limit and the weekly one, each with when it refills. ACP doesn't say it, so every 10 minutes Beluga runs Antigravity's own `/usage` command headless (`agy -p /usage --output-format json`): it sends no message and opens no conversation, so it uses none of your quota. Beluga also clears what its looks at Antigravity leave (journals of gone conversations, its `acp-server` logs older than a week). Antigravity's own CLI logs stay.

## What's different

- **Reads without asking.** Antigravity reads files (`.env` files too) without asking first, and its own permission rules don't reach reads from Beluga. See [security](security.md#antigravity-runs).
- **Friends' tasks go to Claude or Codex.** Because it doesn't ask before every step, a task a friend sends you runs on Claude (or Codex) when one is set up here, and their card says so.
- **No guests.** A guest you invite into a project can't prompt Antigravity: switch that conversation to Claude for them.
- **No Fork, no /btw.** Antigravity can't branch a conversation, so a fork starts a fresh one (the files come along), and editing a sent message starts afresh from your edited message.
- **No Terminal view.** Antigravity conversations stay in the chat.
- **Questions mid-run**: Antigravity's own question form doesn't reach Beluga, so when it asks (its `ask_question`), Beluga asks you for it: the same card Claude's questions get, on your phone too. Your answer goes back to Antigravity as its next turn (the question also stays written in its answer).
- **A declined step.** Antigravity ends its turn without a word when a step is turned down, so Beluga tells it why, once, and it answers.
- **Gemini looks around a lot.** On Gemini 3.8 Flash, Antigravity often reads and searches well past what you asked (other folders, your home folder) before it answers. Its commands still come to you, but a Claude model on your plan keeps closer to the request.
- **Your plan's quota.** Every message uses some of your Antigravity quota, and so do Beluga's small asks when Antigravity is your agent (naming a worktree, drafting a task). When it runs out, the card says so; the Usage tab shows what's left, per model family.
- **Your project's rules, not Antigravity's global ones.** In Beluga, Antigravity follows your project's `AGENTS.md`, `GEMINI.md` and `.agents/` rules and Beluga's instructions, not your global rules (`~/.gemini/GEMINI.md`, `~/.gemini/AGENTS.md`, `~/.gemini/config/rules/` and the like). agy has no switch for that, so Beluga starts it on a Gemini folder of its own, `~/.beluga/agy-gemini` (`--gemini-dir`): everything of `~/.gemini` linked in (your sign-in, conversations, settings, skills, plugins, MCP servers) except those rules. A file agy saves there goes back to `~/.gemini` on its next start. Antigravity in your terminal still reads them. On Windows, and with no global rules, it reads `~/.gemini` as it is. A project with only a `CLAUDE.md` gives it nothing to read: Antigravity doesn't read that file.
- **Your MCP servers**: the ones in your Antigravity config run in its conversations, as they do in Antigravity. Settings › MCP lists Claude Code's and Codex's.
- **Deleting a chat** deletes Antigravity's own record of it too (its conversation file and notes in `~/.gemini/antigravity-cli`).

## Google's terms

[Google Antigravity's terms](https://antigravity.google/terms/) (§6, as read on 1 December 2026; the page has no date) say how other software may use Antigravity.

It may not:

- use Antigravity's credentials or OAuth tokens in third-party software, tools or services, outside Antigravity's own runtime (§6a);
- modify or bypass the Antigravity runtime, or use its harness as a raw model proxy for an outer agent loop or an inference backend (§6b);
- share, pool or resell one person's entitlements across several users (§6c).

It may run the unmodified harness through its supported interfaces:

- a third-party UI around it over the Agent Client Protocol;
- calling it as a tool or a subagent from another harness;
- the Antigravity CLI headless;
- configuring it through what it supports for that: custom agents, MCP servers, skills, rules, hooks, plugins and supported prompt extensions.

Breaking the terms can get your Antigravity access suspended, with a way to appeal. Your Google account isn't affected. A Claude model picked in Antigravity also comes under Anthropic's commercial terms (§8).

How Beluga runs it, against those terms:

| What Beluga does | The terms | |
|---|---|---|
| Runs it through `agy acp`, the CLI you installed and signed in, and never reads, copies or passes on its sign-in | ACP wrapping is allowed; credentials stay inside Antigravity (§6a) | Within them |
| Plans, the board's Start, Whales and other agents' requests drive it | "Calling it as a tool or a subagent from another harness" | Within them |
| Beluga's instructions go in `_meta.antigravity.systemPrompt.append`, which `agy acp` says it takes when it starts | A supported prompt extension | Within them |
| Beluga's tools reach it as MCP servers | MCP servers are named | Within them |
| What it asks about goes through Beluga's gate; Stop cancels the turn; a stuck or quiet run is watched, and ending it ends its process group | Nothing in it is modified or bypassed | Within them |
| What's left of your quota comes from its own `/usage`, headless | The CLI headless is named | Within them |
| Your project's rules, not your global ones: it starts with `--gemini-dir` on `~/.beluga/agy-gemini`, links to everything of `~/.gemini` but those rules | An `agy acp` flag; its runtime isn't changed | Within them (the flag isn't one of the customizations the terms name) |
| Side calls (naming a worktree, drafting a task, a chat's answer) when it's your agent go to it as a conversation of their own, in its full harness | Close to "an inference backend" (§6b), though nothing in its harness is bypassed | To watch |
| No friends' tasks and no guests on it (`canGateEveryTool: false`, `src/shared/runtime-fallbacks.ts`) | One person's entitlements aren't shared (§6c) | Within them; keep it that way |

Antigravity is offered again in Beluga on that reading. Beluga stopped offering it in #657, on an earlier reading of the same section: that an outer harness shouldn't drive it at all.

## Checking it

Antigravity runs on Beluga's ACP core ([ACP agents](acp.md)): what it does past ACP is its extension (`src/agent/runtime/antigravity/extension.ts`).

`npx vitest run tests/antigravity-flow.test.ts` runs it against a scripted `agy acp` in the shapes the Antigravity CLI 1.5.8 sends. `npx tsx scripts/live-antigravity.ts` runs the same checks against your real `agy` (about 15 messages of your quota).
