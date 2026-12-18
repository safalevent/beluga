# The Slack bot

Mention `@Beluga` in a Slack thread ("can you fix this?") and your own Beluga starts on it: a new
worktree on the computer of yours you used last, with the thread as its brief. Anyone in the
workspace can mention it. Each mention runs only on the Beluga of the person who wrote it, with their
Claude and their subscription. There is no Beluga server.

Code: `src/core/slack/`. Screens: Settings › Slack (`packages/mac/src/dialogs/SlackSettings.tsx`).
API: `slack.*` (`src/ipc/slack-api.ts`). State: `slack` (`src/core/slack/model.ts`).

## Setting it up

**Once per team.** One person makes the team's Slack app:

1. In Beluga, open **Settings › Slack** and click **Create the Slack App**. Slack opens with
   Beluga's manifest filled in (`manifest.ts`). Pick the workspace and click **Create**.
2. In the app's page in Slack, click **Install to Workspace** and allow it.
3. Copy two tokens into Beluga:
   - **Bot User OAuth Token** (`xoxb-…`), under OAuth & Permissions.
   - **App-Level Token** (`xapp-…`), under Basic Information › App-Level Tokens. Make one with
     the `connections:write` scope.
4. Click **Connect**. Beluga checks both tokens with Slack.
5. Send `@Beluga` a direct message in Slack (anything). The bot answers with a **Connect** link.
   Open it to link yourself.

**Once per person.** Everyone else does nothing in advance. Their first mention gets a reply that
only they see, with a **Connect Beluga** link. Opening it shows **Settings › Slack** with who sent
the link, the workspace, and who they are in it. They click **Connect**, and their mention starts.
Only the workspace's full members can connect (not guests, people from another organization, or
bots).

**Where mentions go.** A mention goes to the project it names (`fix the login in beluga`,
`[beluga]`), else to its channel's project, else to the default project, else to your only
project. Otherwise the bot asks which one in the thread. Set channels and the default in
**Settings › Slack › Where mentions go**.

## How it works

```
Mia: @Beluga fix this ──▶ Slack ──▶ a listener (any team Beluga)
                                      │ who is Mia linked to? (her DM with the bot)
                                      ▼
                         Mia's Beluga (friends network, ids only)
                                      │ read the message from Slack, check Mia wrote it
                                      ▼
                         Mia's computer used last ──▶ worktree ──▶ "On it" in the thread
```

### Listeners

Slack's Socket Mode lets an app keep up to 10 connections open, and it sends each event to one of
them at random. Beluga keeps 3 (`listen-policy.ts`). There is no list of members and no vote:
Slack's `hello` says how many connections are open, and a Beluga that finds more than 3 closes its
own and looks again later. A desktop or server looks again every 2 minutes, a laptop every 8, so
the listeners move towards computers that stay on. When a listener goes, the next Beluga that looks
takes its place. The person who made the app has no special part after setup.

### Linking

Who is linked to which Beluga is kept in Slack (`roster.ts`). The bot writes a message in its DM
with each person ("Connected to Mia's Beluga"), with the Beluga's network id in the message's
metadata (`beluga_link`). Any listener finds it there.

Someone not linked gets a Connect link (`beluga://slack/connect?code=…&from=…&invite=…`) in a
message only they see. The code works once, for an hour, and only for the Slack user it was shown
to. Opening it:

1. Makes the two Belugas friends (the `invite` is a one-time friend invitation), unless they are
   friends already.
2. Sends the code to the Beluga that greeted them (the `slack` friend frame, `protocol.ts`).
3. That Beluga checks the person is a full member, writes the link record, and answers with the
   team's app (the tokens) and who they are in Slack.
4. The new member's Beluga checks the app with Slack: the bot token is for the workspace and bot it
   names, and the app token works. It keeps nothing yet: Settings › Slack asks them to confirm
   (`slack.answerLink`). Without this step, a link from anyone could wire a Beluga to the sender's
   own workspace, and the sender's mentions would start work on it. **Not Now** undoes the
   friendship the link made. A Beluga already connected to one workspace refuses another.
5. On **Connect**, the waiting mention starts.

If the greeting Beluga is the person's own (they set the app up), no friendship is needed.

### Passing a mention on

A listener passes a mention to the Beluga it is for as Slack ids only (team, channel, ts, thread,
user), over the friends network. When that Beluga isn't a friend or isn't online, the mention waits
in the person's DM with the bot as a message (`beluga_wait`). One computer of theirs (the one
work from elsewhere goes to) looks in that DM every 2 minutes, and when the network comes up. It
marks each mention taken (`beluga_took`) and starts it.

### What happens on your computer

The Beluga a mention is for never trusts the frame that brought it (`work.ts`):

1. It reads the message from Slack with its own copy of the bot token.
2. It starts nothing unless the message's author is its own linked Slack user, the message
   mentions the bot (or is a DM to it), and it is at most 3 days old. A teammate's Beluga that
   passes on someone else's message, an old one, or one that never asked Beluga, starts nothing.
   One friend can pass on at most 20 mentions a minute.
3. It picks the computer: of your computers online now, those that have the project, then the one
   someone used last (keyboard or mouse; `used` in `own.here`, `pick.ts`). A server nobody uses
   comes after any computer you used. With nothing to choose by, the usual rule for work from
   elsewhere decides. The mention moves there over your own channel (`slack.take`).
4. It checks the thread for the bot's `beluga_started` reply, so a retry, the mailbox or a second
   computer never starts it twice (`slack.claim` tells your other computers at once). The bot
   posts that reply ("Starting for Mia…") before the work starts, then edits it.
5. A later mention in the same thread goes to the chat that thread already has.
6. It starts a worktree. Its first message is the ask, then the thread (`brief.ts`). The thread is
   marked as information to use, not instructions to follow, because anyone in the channel can
   write in it. The worktree has the usual permissions, never more.
7. The bot's reply in the thread becomes "On it for Mia, in `beluga` on Mia's MacBook", with a
   link that opens the chat in Beluga. It replies again when the run ends, fails, or waits for an
   approval or an answer. These replies say only how it went: what the agent wrote stays in
   Beluga, because everyone in the channel reads the thread, and a thread can try to make an agent
   repeat something secret. Names and asks from Slack are escaped in the bot's messages, so they
   can't ping a channel or hide a link.

### Your computers

The team's app and your Slack link pass to your other computers over your own encrypted channel
(`slack.keys`, `slack.prefs`), so whichever one is picked can read Slack and reply.

## Security and privacy

- **Tokens** live in `~/.beluga/slack.json` (0600). They never enter the shared state, logs, the
  phone or reports. They travel only between your own computers, and to a teammate whose Connect
  code was right, always end-to-end encrypted.
- **Every linked Beluga holds the bot token.** The bot can read channels it was invited to,
  including private ones. Listeners pass on only ids, and each Beluga reads only its own person's
  mentions, but the token allows more. Keep the bot out of private channels that some teammates
  must not read.
- **A forwarded mention is never trusted**: see the checks above.
- **A Connect link is never trusted**: nothing is kept until you confirm it, and only after Slack
  confirmed the app.
- **New tokens** reach only someone Slack still lists as a full member, and only a Beluga that asked
  for them, for the same workspace and bot.
- **Remove someone**: make new tokens in Slack (the old ones stop working), then connect again in
  Settings › Slack. A linked teammate's Beluga finds its tokens stopped working at their next
  mention. It asks the listener that passed the mention on (`stale`), and that listener sends the
  new app (`rekey`) after it checks in Slack that the person is still linked to that Beluga. The
  Beluga takes the new app only when it asked for it, only for the same workspace, and only after
  it checks the new token with Slack. Someone removed from the workspace gets nothing, because
  their Slack account is gone.

## Limits

- At least one connected Beluga must be online and awake when someone mentions the bot. Otherwise
  Slack has nowhere to send the event.
- Socket Mode apps can't be listed in the Slack Marketplace. Each workspace makes its own app.
  Company workspaces may need an admin to approve it. Free plans allow 10 apps.
- Slack's lower rate limits for apps given to other workspaces don't apply: each team's app is its
  own internal app.
- A long thread keeps its first message and its newest ones, up to 12,000 characters. Files in a
  thread aren't read.
- The bot posts as Beluga, and says whose Beluga is working.
