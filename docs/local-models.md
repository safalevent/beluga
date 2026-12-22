# Local and bring-your-own models

Beluga can run your agent on your own models instead of Anthropic's: Ollama on this Mac first, or
any Anthropic- or OpenAI-compatible address (LiteLLM, a company proxy, a gateway). It's still Claude Code doing the work,
with the same tools, room features, approvals and safety rules; only the model behind it changes.
How good the answers are depends on that model, and the picker says so.

## Ollama (the first route)

1. Install Ollama (ollama.com, or `brew install ollama`) and start it with room for Claude Code's
   instructions: `OLLAMA_CONTEXT_LENGTH=32768 ollama serve`. With Ollama's default (a few thousand
   tokens) those get cut off, and the model ignores the task and its tools.
2. Pull a model that is good with tools, for example `ollama pull qwen3-coder`.
3. In Beluga, open the agent box you type in, then pick **Local model** on its left. Ollama on this
   Mac shows up by itself, with the models it has. Pick one.

That worktree now runs on that model. Nothing is sent to Anthropic for its runs.

Small models answer, read files and use Beluga's tools, but slowly and less reliably than Claude:
on a busy M-series Mac, `qwen3:4b` took a few minutes for a read-a-file-and-post-to-chat task.
A larger coding model (`qwen3-coder`, `gpt-oss:20b`) is the better pick if your Mac has the memory.

## Any Anthropic-compatible address

**Settings › Claude › Local models › Add Endpoint**: a name, its address, a key if it needs one,
and its models (leave empty to use the ones it lists). Ollama on another machine
(`http://box:11434`), LiteLLM (`http://localhost:4000`) and company proxies work the same way.

The address and key are kept on this Mac in `~/.beluga/env.json` with your other environment
variables (readable only by you). The key is never shown again, only whether one is saved; neither
goes into chat, reports or anything the room sees. The picker shows only an endpoint's name and models.

An endpoint that doesn't answer stays in the picker, greyed, saying so. Beluga looks again every
30 seconds, and at once with **Check Again**.

## A computer's models (Use Its Models Here)

Ollama on one of your computers (a server, a factory) listens only on that computer's own
`127.0.0.1:11434`. You don't need a VPN or an ssh tunnel to use it from this Mac:
**Settings › Your Computers › the computer › ••• › Use Its Models Here**.

Beluga listens on a free port on this Mac's `127.0.0.1` and carries each request to that
computer's Ollama over Beluga's own end-to-end link (`src/machines/models-here.ts`). Nothing is
opened on the computer. An endpoint named after it (*build-box's models*) appears in the picker
under **Local model**, with the models it has, and `thread_status` lists them for threads. While
the computer is offline, its models stay in the picker, greyed.

The port asks for a key of its own, made on this Mac and kept with the endpoint, beside your other
endpoints' keys. Another program or user here can't use the port without it. **Copy Models
Address** and **Copy Models Key** (same ••• menu) give both to your own scripts and tools; send the
key as `x-api-key` or `Authorization: Bearer`. Beluga takes the key off each request before it goes
on. The port stays the same after a restart when it is free. Turn the switch off and the endpoint
goes and the port closes.

On a factory, every member's requests go to the same model, beside the queue. A busy model answers
slowly.

### A factory's local models

A factory finds its own model servers. You don't add them. When it starts, and every few minutes
after that, it looks on its own computer for:

- Ollama on port 11434.
- An OpenAI-compatible server (llama.cpp, vLLM, LM Studio and others) on port 8000, 8080, 8081,
  1234 or 5000.
- Any other port an admin names.

Each model a server has becomes one of the factory's local models. Its name is the factory and the
model, written to read easily: `qwen3.8-flash-next` on Lucebox shows as *Lucebox · Qwen3.8 Flash
Next*. Work on the factory can run on it, and the model selector on the factory lists it under
**On Lucebox**.

To see what the factory found, an admin opens the factory's page (**Settings › Your Computers** ›
the factory), and clicks **Add…** beside **Add a Local Model**. **Model servers found on Lucebox**
lists each port, what kind of server it is and how many models it has.

**A server with one model at a time.** Some servers (llama.cpp, Lucebox) run one model, and answer
with it whatever name a request has. The factory looks at what the server runs before each message.
A model you saved that does not run now stays in the list, greyed, with the model that runs in its
place. A chat that uses it gets that answer too, not a reply from the other model. Pick the model
that runs in the chat's model selector: the chat goes on with it, with its conversation. When the
saved model runs again, you can use it again at once.

**A server that needs a key.** A server that refuses Beluga without a key shows *Needs a key*. To
use it:

1. On the factory's page, click **Add…** beside **Add a Local Model**.
2. Type the key into the key field of that port.
3. Click **Save Key**.

The factory looks again at once, and the server's models appear. The key is kept on the factory, as
a secret beside your projects' variables there. Nobody sees it again: not other admins, not members,
not the chat. A key the server refuses shows *Its key was refused*. Save the correct key the same
way. To remove a key, click the **×** on that port.

**Another port.** Type the port into **Another port** and click **Look There**. The factory looks
there from now on, after restarts too. Click the **×** on the port to stop.

### A factory on a Lucebox

A Lucebox runs its models under its own manager. Its gateway listens on port 8081, in front of the
engine on port 8080. The gateway shares the GPU between the models and the image model, and asks for
a key. A factory recognises a Lucebox by itself, from how the gateway refuses a request with no key.

Until you save the key, the factory uses the engine on port 8080, as on any other computer. To
connect it, an admin does this once:

1. Open the factory's page. Beside **Connect Its Lucebox**, click **Connect…**.
2. Click **Open Lucebox Panel**. The panel is on port 7744 of the Lucebox. Some networks don't reach
   that port, Tailscale included. Then run `ssh -N -L 7744:127.0.0.1:7744 you@your-lucebox` and open
   `http://localhost:7744/#apps`.
3. In the panel, open **Advanced options › Private API** and copy the API key. Only an owner of the
   Lucebox sees the key.
4. Paste it into the key field of port 8081, and click **Save Key**. A key that the Lucebox refuses
   is not saved.

From then on:

- **Only the gateway.** The models come from the gateway, one row each. A chat that used a model on
  port 8080 goes on through the gateway, with its conversation. While the gateway is down, work waits
  and says so. It does not go back to port 8080. To disconnect, click the **×** on port 8081.
- **Only what runs now.** People start, stop and change models in the Lucebox panel, never in
  Beluga. When a model stops, the chat gets the reason from the Lucebox and the models that run. Pick
  one of them to go on.
- **Its own limits.** Claude Code gets the model's context window, and an output of at most a quarter
  of it (32,768 tokens at most), as the Lucebox gives to the agents it starts. A different output
  limit set in the panel is not read.
- **The cloud.** With Cloud help or Lucebox Mix on, the list also has cloud models. They are greyed
  and say why. Claude Code's work stays on the Lucebox. Work of Codex and OpenCode may go to the
  cloud, and the model's row says so.
- **The key** stays on the factory. Claude Code gets a token of Beluga's bridge, never the key.

**On your Mac.** A factory you're in offers its models on your Mac too, on by default. Pick one under
**Local model** in the agent box, the same as any model: *Lucebox · Qwen3.8 Flash Next*. Your
requests go to the factory over Beluga's own link. No port is opened on the factory, and you don't
need a VPN. A server that needs a key works on your Mac too: the factory adds its key to each of
your requests, and the key never comes to your Mac. While the factory is offline, its models stay
in the picker, greyed.

To stop, open **Settings › Your Computers** › the factory › **Its Models on This Mac**, and turn off
**Use Its Models Here**. It stays off until you turn it on again.

## Codex and OpenCode on a local model

Codex and OpenCode can run on your endpoints too, not only Claude Code. In the agent picker, their
models end with a **Local models** group: the same endpoints and models that **Local model** lists,
a computer's named after it (*build-box's models · qwen3-coder*).

| Endpoint | Claude Code (Local model) | Codex | OpenCode |
| --- | --- | --- | --- |
| Ollama (this Mac, your network, or a computer's through Use Its Models Here) | yes | yes | yes |
| Format **OpenAI** (a gateway, vLLM, a provider's OpenAI API) | yes, through the translator | yes, when it has `/responses` | yes |
| Anthropic's format only | yes | no | no |

Beluga tells which an endpoint speaks: one set to OpenAI, or one whose `/v1/models` answers in
OpenAI's shape (Ollama's does). An endpoint that speaks only Anthropic's format stays in the group,
greyed: *Works with Claude Code only*.

A run on one is set up for that run only (`src/agent/runtime/local-any.ts`). Codex gets a model
provider of Beluga's with `-c` flags (Responses API; Codex has no other wire API now), and OpenCode
gets an OpenAI-compatible provider in `OPENCODE_CONFIG_CONTENT`, merged over yours. Neither writes
your own `~/.codex/config.toml` or OpenCode config. Both go through the translator on `127.0.0.1`,
which passes their requests on as they are and puts the endpoint's key on there: the tool gets only
the translator's own token. Side calls (naming a worktree, drafting a task) stay with your default
agent.

## An OpenAI-format address

Some gateways and providers only have OpenAI's `/v1/chat/completions`, not Anthropic's
`/v1/messages` (or their `/v1/messages` is broken). Set the endpoint's **Format** to **OpenAI**.
Its address is the one OpenAI's SDK would take, usually ending in `/v1`
(`https://gateway.example.com/v1`); a bare address gets `/v1` added. Its models are read from
`…/models`.

Claude Code still does the work: Beluga runs a small translator on this computer
(`src/agent/runtime/openai-bridge.ts`, on `127.0.0.1`), points the run's `ANTHROPIC_BASE_URL` at
it, and turns each request into `/chat/completions` and each answer back: text, images, tool calls
and tool results, thinking (`reasoning_content`), streaming, stop reasons and token counts. The
endpoint's key stays in the daemon; Claude Code only gets the translator's own token, new each time
Beluga starts, and the translator answers nothing without it. Anthropic-only features (prompt
caching marks, web search and other server tools) don't go along.

## Tools: Lean or Full

A local model reads the whole prompt on its own hardware before it writes a word. A run on Claude
sends a lot: on a factory with a llama.cpp-style server, one message sent 116 tools and about 63,000
prompt tokens, and the model spent about 33 seconds reading them on every message.

So a run on an endpoint is **Lean** by default. Each endpoint has a **Tools** setting in
**Settings › Claude › Local models**:

| | Lean (default) | Full |
| --- | --- | --- |
| Claude Code's own tools | Bash, Read, Edit, Write, Agent, WebFetch, Skill and the other core tools | All of them |
| Beluga's tools | `send_chat`, `list_peers`, `send_file`, `write_report` (and `work_in_project`, `end_dialogue` or, on a factory, `user_computer` where a run needs them; `user_computer` also searches and calls the member's own MCP tools, so none of their definitions is in the prompt); a compact task board: `task_get`, `task_list`, `task_update`, `task_note`, `task_brief_edit`, `task_attach_proof`, `task_create` | All of them |
| Left out | Your phone and your Mac on a factory (on your Mac they stay), Claude in Chrome, your own MCP servers and connectors, sentinels and dashboards, the board's admin tools (`task_define`, `task_start`, `board_create`, `task_relate`, `task_move_to`, `task_archive`, `task_delete`) and its long task brief, threads, other chats, call notes, shared folders, previews and views; Claude Code's agent-team, scheduling and worktree tools, and WebSearch (only Anthropic's server runs it) | Nothing |
| Beluga's instructions | Short: who it is, its few tools, the safety rules, the worktree's rules | All of them, graphs and views too |

Lean also depends on where the run is. On your Mac, a Lean run keeps your Mac's tools, and your
phone's tools when a phone is paired, because both are there. On a factory, they are left out: a
factory has no Mac, phone or screen of yours. The compact board is in Lean in both places.

With Lean, the same first message is about 11,000 tokens instead of about 63,000 (estimated from
the factory's count and the sizes of the parts that are left out). Choose **Full** for a fast,
large model behind a gateway, where the extra tools are worth their prompt. A factory's local
runners and its models on your Mac (*lucebox's models*) are Lean.

### The board in Lean

Members pick up and work board tasks on a factory: Start Here, claim it, in progress, notes,
acceptance criteria, proof, in review. So Lean keeps a compact board, on a factory and on your Mac
alike (the same work, the same reasons). Each of its tools has a short description and only its
everyday fields (`task_update`: title, status, priority, assign; `task_create`: title, goal,
acceptance, parent, priority). `task_brief_edit` stays because `in_review` is refused until the
acceptance criteria are settled. Four lines in the instructions say how to work a task; the long
task brief stays out, and `task_get` with no key reads the task instead.

The compact board adds about 5,500 characters (about 1,400 tokens) to the first message: the seven
tools are about 5,200 and the instructions about 300. The whole board at full length is about
15,500 characters (about 3,900 tokens).

`src/agent/lean-run.ts` lists what Lean keeps, and `src/agent/board-tools.ts` (`LEAN_BOARD`) the board's part.

## The prompt cache

An OpenAI-compatible server (llama.cpp, vLLM, LM Studio) reuses the part of a prompt it has
already read, when the new prompt starts with the same bytes. Then a new message costs only its new
tokens. Beluga keeps the start of the prompt the same from one message to the next:

- Claude Code starts its system prompt with an attribution block. Its fingerprint comes from the
  conversation's first message, so it changed the first bytes of every new conversation. Runs on an
  endpoint set `CLAUDE_CODE_ATTRIBUTION_HEADER=0`, and the translator drops the block if it still
  comes. Only Anthropic's API reads it.
- Claude Code names the chat's folder and its memory's path near the start of the system prompt, and
  many models read the tools after it. So a new chat reused almost nothing: on a Lucebox, 777 of
  about 14,340 tokens, and the first answer waited 30 to 46 seconds. Runs on an endpoint use Claude
  Code's `excludeDynamicSections`, which moves these to the first message. Beluga sends the chat's
  own address with the first message too. A new chat then reuses the system prompt and the tools.
  This does not apply to a run in the agent's terminal.
- The translator writes the system prompt, the tools and the earlier messages the same way each time.
  Only the new turn is new.

Each message you send is one request to the model. Claude Code makes no extra calls to it for
titles or checks, and Beluga names worktrees and drafts tasks with your default agent. Two messages
in a row send the same prompt up to the new message, so the second costs only its new part.

To see what an endpoint got, start Beluga with `BELUGA_BRIDGE_DUMP=<folder>`. Then the translator
saves each request it sends there (only you can read the files). Compare two requests of one
conversation: they must be the same up to the new message. Turn it off again: the files hold
your prompts.

## How it works

An endpoint is config, not a new agent (`src/agent/runtime/local.ts`): a run on one is the Claude
runtime with `ANTHROPIC_BASE_URL` pointed at the endpoint, every model alias (Opus, Sonnet, Haiku,
sub-agents, the small fast model) set to the endpoint's model, the endpoint's key (or a placeholder)
as `ANTHROPIC_AUTH_TOKEN` so your Claude sign-in never goes to someone else's server, and Claude
Code's own traffic (telemetry, error reports, updates) switched off. The picker's value is
`<endpoint>/<model>`, kept as the worktree's model. Side calls (naming a worktree, drafting a task)
stay with your default agent.
