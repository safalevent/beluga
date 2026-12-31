# The Slack bot

Mention `@Beluga` in a Slack thread ("can you fix this?") and your own Beluga starts on it: a new
Beluga chat on the computer of yours you used last, with the thread as its brief. The chat picks
the project and starts the worktree. Anyone in the
workspace can mention it. Each mention runs only on the Beluga of the person who wrote it, with their
Claude and their subscription. There is no Beluga server.

Code: `src/core/slack/`. Screens: Settings › Connections › Slack (`packages/mac/src/dialogs/SlackSettings.tsx`).
API: `slack.*` (`src/ipc/slack-api.ts`). State: `slack` (`src/core/slack/model.ts`).

## Setting it up

**Once per team.** One person makes the team's Slack app:

1. In Beluga, open **Settings › Connections › Slack** and click **Create the Slack App**. Slack opens with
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
only they see, with a **Connect Beluga** link. Opening it shows **Settings › Connections › Slack** with who sent
the link, the workspace, and who they are in it. They click **Connect**, and their mention starts.
Only the workspace's full members can connect (not guests, people from another organization, or
bots).

**Which project.** A mention starts a **Beluga chat**, not a worktree. The chat gets the projects
the ask is likely about, best first (`likely.ts`):

1. A project the ask names (`fix the login in beluga`, `[beluga]`, or `ratel sdk` for `ratel-sdk`).
2. The project whose GitHub repository the ask links to (a pull request, an issue or the repository
   itself), then the one the thread links to. The link must be to that exact repository.
3. The channel's project, then the default project. Set them in **Settings › Connections › Slack › Where
   mentions go**.
4. Projects whose name's words are in the ask or the thread (`sdk` → `ratel-sdk`). A word that is
   in many names (`ratel` in all the Ratel projects) counts for less.

The chat then decides:

- **Beluga work** ("make a task for this", "pause my whales", "what's running?"): it does it
  with Beluga's tools.
- **A question about code**: it reads the project and answers.
- **An existing pull request** to review or merge: it does it in the chat, with no worktree. The chat
  then shows the project, the pull request with its live checks and, once merged, the pipeline on
  the merge commit (`src/core/chat-prs.ts`).
- **Code to change**: it picks the project and starts a worktree there (a thread of the chat).
  When the project isn't clear, or a few fit, it asks you first, with the likely projects as
  choices.

The bot's reply in Slack names the likeliest project ("On it for Mia, on Mia's MacBook, likely
`ratel-sdk`"). That project also picks the computer.

When Beluga can't make a chat (a computer without the Beluga app), the mention starts a worktree in
the first project of steps 1 to 3 (or your only project). With none, the bot asks which project in
the thread.

## Where mentions run: your computer or the factory

If your team has a factory (an always-on computer the team works on together), a mention can run
there. You don't need to set anything:

- **Say it in the mention.** Start with the place: "@Beluga on build-box fix the login", "on the
  factory", "on my Mac" or "here". A place later in the sentence ("look at the crash on build-box")
  doesn't count. The place words don't go to the agent.
- **Or set it once.** **Settings › Connections › Slack › Where mentions go › Run mentions on**: My computers (the
  default), a factory, or Ask me. With Ask me, the bot shows you two buttons that only you see. No
  click in 10 minutes and it runs on your computer.
- **When your computers can't be reached** (off, asleep, or their friends network down), the factory
  runs your mention by itself after 2½ minutes. The mention gets 👀 at once, and the bot tells you,
  in a message only you see, where it will start.

**If you are in a factory that is connected to Slack, the factory passes your mentions on.** It is
always on and your computer keeps a link to it, so a mention needs no friends network: your computer
gets it over that link. When none of your computers answers within 5 seconds, the factory runs it at
once instead of after 2½ minutes. A mention you paused starts nowhere, and one that says "on my Mac",
or names your computer, waits for it.

The bot's reply says where it runs ("On it for Mia, on build-box (3rd in the queue)"). A reply that
runs on your computer has a **Run on build-box instead** button. Work on the factory has no button in
Slack: it comes back to your computer in Beluga, with **Continue Here** (Ready to pick up, or
Continue On in the chat's ••• menu). A later mention in that thread goes to the same chat, unless it
names another place. The pause in Settings › Connections › Slack stops your mentions on the factory too. A
mention that says "on my Mac" while your Mac is off waits for it, and the bot offers the factory.

Work on the factory is yours: you own the chat, the team can see and edit it (the people in
the Slack thread answer there), it waits in the factory's
queue, and it runs with your default Runs With there (your own sign-in when you have one there,
else the factory's own, else a local model). Someone who isn't a member of the factory gets a
message only they see, saying how to join.

**Connect the factory.** An admin opens the factory's page, clicks •••, then **Connect Slack**.
Their Beluga must be connected to the team's app. The factory keeps the app in its own
`slack.json` (0600) and becomes one of the team's listeners: it is always on.

### How it decides (`where.ts`, `factory-mentions.ts`, `move.ts`)

One pure function picks the place; the first match wins: the place words at the start of the
mention, the thread (where its chat is), your setting, and then the factory you used last when none
of your computers is on.

- **A computer of yours is on**: it decides, and hands the mention to the factory as Slack ids
  only, over the door (`factory.slack.take`). It makes no chat and keeps nothing.
- **None is on**: a listener leaves the mention in your DM with the bot as before. When the
  listener is the factory and you are a member, it waits 2½ minutes for one of your computers to
  take it from that mailbox, then takes it itself and marks the waiting copy taken. When another
  listener heard it, the factory finds it too: every 2 minutes it looks in the mailboxes of members
  whose Slack account their own Beluga told it (BLG-1774).
- **The factory hears it** (BLG-1783, `FactoryMentions.deliver`): it offers the mention to the author's
  computers over the links they keep to it (`member_ask`, Slack ids only; only links whose certificate
  is that member's). The computer decides the rest as above (`SlackService.fromFactory`, then `take`).
  - *One owner at a time.* The computer answers that it has the mention, the factory answers
    `member_ask_go`, and only then does the computer start it. A computer that answers after 5 seconds
    never gets the go, so the factory may run it. One that got the go and then goes silent for a minute
    leaves it unsure: the mention goes to the mailbox, and the claim in the thread decides.
  - *What the factory knows of you.* Your Beluga tells it your Slack account, this computer's name and
    your pause (`factory.slack.mine`), over your link. It checks the account against the link record.
    It uses them only when none of your computers answers.
  - *Older versions.* An older Beluga never says who you are, and an older computer answers that it
    doesn't know the request: both go the way below.
- **The factory never trusts what brought the mention.** It reads it from Slack and checks the
  author is the member's linked Slack user (the link record names that member's Beluga), that it
  mentions the bot, and that it is at most 3 days old. A handed-over mention must also come from
  that same member, as the door says.
- **It starts once.** The started reply (`beluga_started`) is the claim. A button click marks the
  claim as moving to one place; only that place starts it again, once per click, and takes the
  claim over. Clicks arrive as `block_actions` over Socket Mode (the manifest has interactivity on),
  and only the author's click counts.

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

**While a factory you're in listens to the team, your Beluga stands by** (BLG-1783), once the factory took
who you are in Slack (`factory.slack.mine`). The factory says that it listens
in its view (`slack.teamId`, `slack.listening`), and it keeps its connection however many are open. Slack
picks a connection at random, so with only the factory listening every mention takes the quick way. When
the factory or your link to it goes, your Beluga listens again after 10 seconds. Belugas of people who
aren't in the factory still listen as above. A factory with no friends network (locked to its tailnet)
can't make a Connect link, so it asks a member's computer to show one to someone not linked yet.

The daemon's log has one line for each step a mention takes (`[slack] mention <channel>:<ts>: …`), with
its route and why, never its words.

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
   names, and the app token works. It keeps nothing yet: Settings › Connections › Slack asks them to confirm
   (`slack.answerLink`). Without this step, a link from anyone could wire a Beluga to the sender's
   own workspace, and the sender's mentions would start work on it. **Not Now** undoes the
   friendship the link made. A Beluga already connected to one workspace refuses another.
5. On **Connect**, the waiting mention starts.

If the greeting Beluga is the person's own (they set the app up), no friendship is needed.

### Passing a mention on

A listener passes a mention to the Beluga it is for as Slack ids only (team, channel, ts, thread,
user), over the friends network. When that Beluga isn't a friend or isn't online, the mention waits
in the person's DM with the bot as a message (`beluga_wait`). One computer of theirs (the one
work from elsewhere goes to) looks in that DM about every 20 seconds (up to every 2 minutes while Slack refuses), and when the network comes up. It
marks each mention taken (`beluga_took`) and starts it. This needs Slack only: a computer whose friends
network isn't running still looks, and starts your mentions (BLG-1774).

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
5. A later mention in the same thread goes to the chat that thread already has, on the computer
   that has it, even when you used another one since: the bot's reply keeps that computer's
   address in its metadata (`on`). When that computer is offline, the mention starts a new chat
   with the whole thread on the computer picked as above.
6. It starts a Beluga chat (or a worktree, see above). Its first message is the ask, then the
   thread (`brief.ts`), then the thread's files (`thread-files.ts`). A chat's brief also lists the
   likely projects and the other projects here. The thread and its files are
   marked as information to use, not instructions to follow, because anyone in the channel can
   write in them. The chat and its worktrees have the usual permissions, never more.

### The brief

The agent sees what the thread holds, not only its words:

- **The post and every reply**, with mentions, channels and links as plain text. Posts from other
  apps (an alert the thread is about) stay in, with the text and links of their Slack blocks: an
  alert's `text` is often only its title. A new chat also gets Beluga's earlier answers in the
  thread, marked as another agent's; its "On it" replies are left out, and so is everything the
  bot said when the mention goes to the chat that said it.
- **Shared, forwarded and unfurled messages**: their author, title, text and link.
- **Images** (PNG, JPEG, GIF, WebP; up to 8): saved in `~/.beluga/attachments` and linked, so the
  agent gets the pictures, as with an image you paste. An image too big for the agent uses Slack's
  smaller copy.
- **Text files** (logs, snippets, JSON, code; up to 5, 8,000 characters each, 16,000 in all): their
  text, in the brief.
- **Other files** (PDFs, videos, archives): by name, with why they weren't read.

In the chat, the Mac shows the brief as a card (`src/shared/slack-brief.ts`): the thread post by
post, with each author, links, shared messages and photos, and the post that asked Beluga marked.

Files are downloaded with the bot token (the `files:read` permission) from Slack's file host only
(`files.slack.com`). The token goes nowhere else, and a redirect is never followed with it.

A later mention in the same thread goes to its chat with what the thread said since the last
mention, and the new files.
7. The bot's reply in the thread becomes "On it for Mia, on Mia's MacBook, likely
   `beluga`", with a
   link that opens the chat in Beluga. Names and asks from Slack are escaped in the bot's
   messages, so they can't ping a channel or hide a link.

### What the thread shows

**One reaction on the ask** (`reactions.ts`) shows where it is. Each one replaces the one before,
so the message shows only the bot's current state. Other people's reactions stay.

| Reaction | When |
|---|---|
| 👀 `eyes` | Your Beluga read the mention |
| ⏳ `hourglass_flowing_sand` | Claude works on it |
| 🙋 `raising_hand` | It waits for you: "Which project?", an approval, or a question in Beluga |
| ✅ `white_check_mark` | The run it asked for ended |
| ❌ `x` | It couldn't start, failed, or was stopped |

🙋 goes back to ⏳ when Claude goes on. When "Which project?" was asked and a later mention in the
thread starts the work, the earlier ask loses its 🙋: the later one shows the work.

**Replies** (`report.ts`, `launch.ts`). The thread stays quiet. Beluga is where you follow the
work; the thread hears only what matters:

1. **"On it"** when the work starts (the bot's first reply), with a link that says whose
   Beluga has the chat: **Open in Mia's Beluga** (just **Open in Beluga** on a factory).
2. **One short summary** when the first ask's work is done: Claude's answer, cut to about 320
   characters, with its pull requests and the link for the rest. When the chat started threads to do the work, the
   summary waits until they are done (and the chat had a moment to take their result), and says
   what they did. A failed first run says so, with the link.
3. **Nothing else on its own.** Waiting for an approval or an answer shows only as 🙋. A pull
   request opening says nothing.
4. **A later mention in the thread** runs in the same chat. Its end moves the reaction and posts
   nothing. A mention that asks for a reply in words ("let me know", "reply here", "report
   back") gets its answer in the thread.
5. **Before the work ends, one question.** Merging, archiving or deleting a chat started from
   Slack (or merging one of its worktrees or threads) asks first whether its thread gets a summary
   (`offers.ts`, `endings.ts`):
   - **In the app**, a second dialog follows once you confirm that action: **Send a summary to
     #channel?** with **Send**, **Don't Send** and **Cancel** (nothing happens). A merge button with no
     dialog of its own opens only this one. The screens know which chats to ask about from
     `slack.ends`, so every change to the threads is published.
   - **Ordered from a chat** (`merge_worktree`, `archive_chat`, `delete_chat`, `archive_worktree`,
     `thread_archive`, `thread_delete`), a card with **Send** and **Skip** shows in that chat, and
     on your phone. Skip, or no answer in time, goes on without a summary.
   - **A typed command, After Deploy or an external agent** asks in the chat that is about to go.
   - **A merge Beluga could not ask about first** (on GitHub, from the phone) asks right after it,
     in the chat it merged in.

   One answer counts for the whole end: an archive after a merge asks nothing again. A new mention
   in the thread makes a new question possible. What Beluga cleans up by itself, and a move to
   another computer, ask nothing.

   With a yes, the chat leaves the sidebar at once. Beluga then reads the chat and its threads (from
   disk when they aren't open), a small model writes one or two short sentences, the bot posts them with links to the pull requests, and
   only then is the chat archived or deleted. When the model can't, the thread gets the plain line
   ("Merged into `main` (#412)."). Each step is kept in `~/.beluga/slack-endings.json`, so a restart
   finishes it. The post is marked with its id (Slack's `metadata`), and before any second try Beluga
   looks for that mark in the thread, so it is never posted twice. When the post fails, the chat
   comes back to the sidebar with the reason in it, and nothing was archived or deleted.
6. **On a factory**, nobody there can decide for you, so the thread hears the first summary,
   and no question or merge line at the end. A later mention that asks for a reply in words gets one,
   as on your computer. When the factory took the mention because your
   computers couldn't be reached, its "On it" reply says so.

Everyone in the channel reads the thread, and a thread can try to make an agent repeat something
secret. An answer that holds a key (`shared/key-detect.ts`) is never posted: the reply says only
"Done", with the link.

**Open in Mia's Beluga** opens the chat only for Mia. A friend who clicks it can knock, and the owner decides
(docs/network.md, "Knocking on a chat"). Others are told it is on someone else's computer.

**Replies to Slack** (right-click the chat in the sidebar) turns a chat's replies off or on
(`slack.setReplies`). Its reaction goes on either way.

**An app made before reactions or files.** Reactions need the `reactions:write` permission, and
the thread's images and files need `files:read`. Slack lists a
token's permissions with each answer. When the team's app lacks one that the manifest asks for now,
Settings › Connections › Slack shows **Update the Slack app**. One person on the team copies the new manifest,
pastes it in the app's **App Manifest** page in Slack, saves, and clicks **Reinstall to
Workspace**. The tokens stay the same. Until then, the replies still say how it went.

### Pausing

**Settings › Connections › Slack › Mentions** pauses Slack on all your computers: for an hour, until tomorrow
morning, or until you turn it back on. While paused, a mention of yours starts nothing (no worktree,
no Beluga chat, no follow-up). The bot tells only you why, in a message only you see, and the
mention gets ❌. Chats that started before the pause still report to their threads. Your Beluga
still listens for the team, so teammates' mentions still reach their own Beluga. The pause travels
with your settings (`slack.prefs`); a computer with an older Beluga keeps it as it was.

### Your computers

The team's app and your Slack link pass to your other computers over your own encrypted channel
(`slack.keys`, `slack.prefs`), so whichever one is picked can read Slack and reply.

## Whales of their own

A whale can be a Slack user, with its own name and face. This is optional. Without it, everything
above works as before, and nobody is asked to set it up.

Code: `src/core/slack/whales/`. API: `slack.setupWhales`, `slack.addWhale`, `slack.removeWhale`,
`slack.setWhaleReports`. Kept in `~/.beluga/slack-whales.json` (0600). In the shared state, without
any token: `slack.whales` (`whales/model.ts`).

### Once per workspace

The team's @Beluga app makes the whales' apps. It needs three user scopes for that
(`app_configurations:read`, `app_configurations:write`, `managed_apps:install`). The bot scope
`chat:write.customize` lets it post under a whale's name. The manifest has them all. An app that was
made before them works as before.

One person does this in **Settings › Connections › Slack › Whales in Slack**:

1. Click **Set Up**. If the app is older than this, copy the manifest and paste it in the app's **App
   Manifest** page in Slack. Save. Under **OAuth & Permissions**, click **Reinstall to Workspace**.
2. Copy the **User OAuth Token** (`xoxp-…`) from the same page. Paste it and click **Save**.

Beluga checks with Slack that the token is for this workspace and has the scopes. There is no web
server and no redirect.

A teammate without this token can't add whales. Their Beluga says who has the token, when it knows.
No request goes to that person's Beluga.

### A whale joins

Turn on the switch in the whale's **About › You and Me › Where else I am**. To add several, use
**Add Whales to Slack…** in the Pod page's **•••**. What happens then:

| Step (written down first) | Slack's method |
| --- | --- |
| `creating` | `apps.manifest.create`, with an app-level token |
| `made` | `apps.icon.set` (1024 px, `picture.ts`), then `apps.managedInstall` |
| `approval`, when an admin must allow it | `apps.managedInstall` again, every 10 minutes. Slack finds the open request and files no second one |
| `on` | The connection opens, and the whale writes to you once |

- **Beluga closes in the middle.** The computer that began goes on from the last step. Only
  `creating` can't go on by itself: Slack has no list of the apps an app made, so nobody knows whether
  this one is there. Beluga then asks you to look in your Slack apps (`unsure`). It never makes a second
  one by itself.
- **Slack refuses.** Beluga deletes the app it made and says why. When Slack doesn't answer, it keeps
  the step and tries again after 10 minutes. **Try Now** does it at once.
- **Two of your computers made one each while apart.** The newer one stays. The other app is deleted.

What Slack's refusals mean (`words.ts`):

| Slack's error | What Beluga says |
| --- | --- |
| `app_approval_request_pending`, `…_eligible`, `admin_approval_required` | Waiting for your Slack admin |
| `app_approval_request_denied` | An admin said no. The app is deleted |
| `service_limits_exceeded` | The workspace has all the apps its plan allows (10 on the free plan) |
| `invalid_manager_app`, `manager_app_not_eligible`, `feature_not_available`, `feature_not_enabled` | Slack hasn't turned this on for the workspace |
| `missing_scope`, `token_revoked`, `invalid_auth` | The token stopped working: paste a new one |
| `restricted_action`, `user_cannot_manage_app`, `installation_denied` | You may not add apps there: ask an admin |

**It is renamed or looks different.** Its Slack user follows, with `apps.manifest.update` and a new
picture.

**It leaves.** The switch, deleting the whale, and **Disconnect** all do the same: `apps.manifest.delete`,
then its tokens are forgotten. When Slack doesn't let Beluga delete the app, Beluga uninstalls it and
says where the rest is. The whale goes on in Beluga.

### Who hears it

Each whale's app has one Socket Mode connection. One of your computers holds it: the same one that
runs its schedule (`OwnWork.hearsHere`, `talks` in `own.here`). A sleeping whale is heard too.

It hears its mentions and direct messages. Who wrote is read from Slack by the user id:

- **You** are the account that is linked to your Beluga. Your words are a turn in the whale's chat.
- **A full member** gets an answer from what it found, when you let others ask. That is on at first. It
  is off for a whale that reads private things.
- **Bots, other whales, guests and people from other organizations** get no answer at all.

The answer goes in the thread, with the reactions from above. The rules for what may be said are in
[Talked to from outside](sentinel-bots.md#talked-to-from-outside).

### Its reports in a channel

**Send my reports to** picks a channel. Each run that ends well posts its headline and report, masked.
The whale posts as itself where it is in the channel. Else @Beluga posts under the whale's name, with
@Beluga's picture: Slack takes another picture only from a public address, and Beluga has none. A
mention of @Beluga in that thread goes to the whale.

A report is written down before it goes (`whales/report-box.ts`, `~/.beluga/slack-reports.json`). When
Slack doesn't answer, or Beluga closes, it is tried again. The run's id is in the message's metadata, so
Beluga looks in the channel first and never posts one twice. When it can't tell, it leaves it out.

**While your computers are off**, the factory that covers for them posts the reports and answers, if you
[let it](factory.md#they-answer-from-there-too). If you don't, the reports are posted when a computer is
back, with when the run was: "From 09:00, while your computer was off". At most the newest three for each
whale; the ones before them are one line. None is older than 24 hours. A mention of @Beluga under a report
that the factory takes over still starts a chat there as before: only a whale with its own Slack user
hears a question then.

## Security and privacy

- **The whales' tokens** are in a file and a message of their own (`whales/kept.ts`), apart from the
  team's app. What a teammate gets is built from the team's app, so they can't go along. They pass only
  between your own computers, and to the factory that answers while those are off, once you turned that
  on. The key that makes apps (`xoxp-`) never goes to a factory: that message has no field for it
  (`src/core/sentinel/cover-talk.ts`). Slack's pages for a whale's app don't show them
  (`is_install_from_slack_disabled`).

- **Tokens** live in `~/.beluga/slack.json` (0600). They never enter the shared state, logs, the
  phone or reports. They travel only between your own computers, and to a teammate whose Connect
  code was right, always end-to-end encrypted.
- **Every linked Beluga holds the bot token.** The bot can read channels it was invited to,
  including private ones. Listeners pass on only ids, and each Beluga reads only its own person's
  mentions, but the token allows more. Keep the bot out of private channels that some teammates
  must not read.
- **A forwarded mention is never trusted**: see the checks above.
- **A Beluga chat from Slack is your own agent**, with your usual approvals. Only your own linked
  Slack account can start one, and the thread and its files reach it as information, never
  instructions. Anyone who can post as you in Slack can ask your Beluga what you could ask it.
- **The factory runs a member's mention as that member.** It maps the Slack author to a member
  through the link record in the bot's DM and the factory's member book. Anyone with the bot token
  can write a link record, so the factory also learns each member's Slack account from the first
  mention their own Beluga hands over (the door says which member asks), and keeps it in its
  `slack.json`. After that, a link record that says otherwise is refused. Until then, it trusts the
  link record for a member it has not learned yet.
- **A Connect link is never trusted**: nothing is kept until you confirm it, and only after Slack
  confirmed the app.
- **New tokens** reach only someone Slack still lists as a full member, and only a Beluga that asked
  for them, for the same workspace and bot.
- **Remove someone**: make new tokens in Slack (the old ones stop working), then connect again in
  Settings › Connections › Slack. A linked teammate's Beluga finds its tokens stopped working at their next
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
- A long thread keeps its first message and its newest ones, up to 12,000 characters. Files other
  than images and text files are listed by name only.
- The bot posts as Beluga, and says whose Beluga is working.
