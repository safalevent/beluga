# Factories

A factory is one computer that stays on and that your team works on together. It runs Beluga
all day, so work keeps going when your Mac is asleep or off. Most often it is a headless Ubuntu
server. A Mac can be one too.

A factory is not your computer and not a member's computer. It has its own identity and its own
key. Everyone on the team adds it to their Beluga, the same way they add a person.

This page is for everyone on a team. Steps that only an admin can take say so. Read
[What a factory is not](#what-a-factory-is-not) before you start.

## The general idea

- **One factory, many people.** Everyone works on the same computer. A new chat is private to
  the member who started it, until they let people see it or edit it.
- **Work runs there.** A chat, a plan or a whale can run on the factory. It runs while your
  Mac is off.
- **A queue keeps order.** When the factory is busy, new work waits its turn. The queue is fair
  to everyone.
- **Your own sign-ins stay yours.** Work on the factory can use your Claude, Codex or OpenCode
  sign-in there. It can also use the factory's own sign-in or key, or a local model.
- **Nothing shows until you join.** A Beluga in no factory shows none of this. Once you join
  one, the factory appears in your app, and the new parts appear with it.

## What a factory is

A factory is a Beluga that runs with no window. It has:

- its own name and its own key, kept on the factory;
- a list of its members, and whether each one is an admin or a member;
- its chats, worktrees, plans and whales, each with an owner;
- a queue of work, and the sign-ins and models it can run work with;
- its own Slack app, if an admin connects one.

## Set up a factory

You set up a factory once. Pick one of these two ways.

### On Ubuntu, in a Terminal

1. Install Beluga on the Ubuntu server as root:

   ```bash
   curl -fsSL https://github.com/beluga-labs/beluga/releases/latest/download/install.sh | sudo sh
   ```

   As root, the installer makes the user `beluga` (set `BELUGA_USER` for another name). It puts
   Beluga in that user's folder, so updates need no sudo, and it turns lingering on for the user.
2. Run this command on the server:

   ```bash
   sudo beluga factory setup
   ```

   `sudo -iu beluga beluga factory setup` also works. Beluga never runs as root.
3. Type a name for the factory when Beluga asks. Press Enter to use the server's name.
4. Beluga prints one line for each step: the service user, the install, lingering, the factory,
   the service, and whether Beluga answers. Then it shows the Set Up checks (see
   [What Set Up checks](#what-set-up-checks)).
5. A failed step says what to do. Do that, then run the same command again. It checks each step
   and continues from the step that failed.
6. Beluga prints an **invite link**, a QR code and a **12-character code**. Give one of them to
   your team. The invite works once, for 24 hours.

Beluga starts at boot, before anyone logs in. When the service user cannot have systemd of its
own, setup as root makes a system service (`/etc/systemd/system/beluga.service`) that runs as that
user. On a computer without systemd, such as a container, Beluga runs until the computer restarts.
Make `beluga up --foreground` the container's command to keep it running.

To set a name in one step, use `beluga factory setup --name "Build Box"`.

If this Beluga is already someone's own computer, with their account, setup stops. A factory must
be a fresh Beluga. To clear an account, run `beluga computers start-fresh` first.

### Over SSH, from your Mac

Use this when your Mac already reaches the server with `ssh`.

1. In Beluga, open **Add a Computer**.
2. Click **•••**, then **Set Up a Factory…**.
3. Pick the server from your ssh hosts, and type its name if you want.
4. Click **Set It Up**.

Beluga installs itself on the server when it is missing, sets it up as a factory, and gives you
the first invite. The setup stops, and changes nothing, when:

- `ssh` can't reach the server with your keys, without a password;
- the server runs a system other than Linux or macOS;
- the server is already a factory, or someone's own computer.

### What Set Up checks

After setup, an admin opens **Settings › Devices**, clicks the factory's row, and clicks **Set Up…**.
This shows the Set Up checklist. Every member can read it. It has five lines:

1. **Tools.** Beluga checks these: git, GitHub CLI, Node.js, Python, Docker, SSH server, Claude
   Code, Codex and OpenCode. Codex, OpenCode and SSH server are optional, so a missing one does
   not show as a problem.
2. **Sign-ins.** The factory's GitHub sign-in, and at least one agent of its own.
3. **Models.** Any local model you add. This is optional.
4. **Projects.** Each project is added by its git URL. Beluga clones it and makes it ready.
5. **Slack.** Optional. It shows whether the team's Slack app is connected.

The checklist also shows **History**: what admins changed, and when, with names only.

An admin can install a missing tool from this list. Beluga runs the install where it can. Some
installs need the server's administrator password. For those, Beluga shows the command. An admin
runs that command in a Terminal on the server, and types the password there. Beluga never sees
or keeps that password.

Projects also need their variables. An admin can **Paste a .env…** for a project, or type one
variable at a time. Beluga keeps the values on the factory, in a file only its own user can read.
Beluga shows only the names afterwards, never the values.

## Join a factory

You can join with an invite link or with its code. Beluga guides you through it.

1. Click **Join a Factory…** in Beluga. You can also find it in **Settings › Devices › Add a
   Computer**.
2. Paste the link (it starts with `beluga://factory#`), or type the code. The code looks like
   `BUIL-DBOX-2468`: 12 letters and digits. Spaces and dashes don't matter.
3. Click **Join**.
4. If the factory lets people in only after an admin says yes, the sheet says **Waiting for an
   admin of \<factory\>**. It asks again every few seconds and goes on by itself when they let you
   in. You can close it and come back.
5. **What you can use there** says which account your work there runs with: your own sign-in, or
   the factory's own until you sign in yourself.
6. Under **Sign In There**, click **Sign In…** beside Claude, Codex or OpenCode to add your own
   sign-in there. You can skip this and do it later on the factory's page, under **My Accounts There**.
7. Click **Start Something on \<factory\>**. A new chat opens with **Runs on** set to the factory.

An invite works once, for 24 hours, for one person. Ask an admin for a new one if it expires.

You need no computer of your own besides the one you join from. The factory is one more place
your work can run, beside **This Mac**.

## Admins and members

Every factory has at least one admin. The first admin is the person who set it up. Admins can
do everything a member can do. They also manage the factory. A member does their own work.

| Admins can | Members can |
|---|---|
| Invite people, and approve or decline a join request | Join with an invite, and ask to join |
| Make a member an admin, make an admin a member, and remove someone | Keep their own chats, plans and whales |
| Change how much runs at once, and set the upkeep | Take tasks, and knock on work they can't edit |
| Add or change the factory's own sign-ins, keys and local models | Add their own sign-ins there |
| Rename the factory, connect Slack, and update Beluga on the factory | Run their own work with their own sign-ins |
| Set up the factory: install tools, add projects, set variables | |

The factory keeps at least one admin. The last admin can't be removed, can't leave, and can't be
made a member.

To change a member's role, an admin opens **Settings › Devices**, and clicks the factory's
row. Its pane lists **People**, and **Asking to Join** above it when someone asked. The admin
clicks **•••** beside a name, then **Make Admin** or **Make Member**. To remove someone, the admin
clicks **Remove…** and confirms. **Invite People…** is at the top of the pane.

## Where a factory shows

A factory is not a friend. It shows in the places you already use, marked with its name.

- **Factories.** The section is under **Projects** in the sidebar, only while you're in a factory.
  To join or set up your first one, open an invite, or use Settings › Devices ›
  **Add a Computer…** › •••. Each factory you're in is one
  group: its mark, its name and a dot for whether it is online. Hover its name for your role, who
  is online ("2 of 3 online", you included while you reach it) and its line. Click the name to fold
  the group.
- **Mine and Others'.** In each group, your own chats and worktrees there come first. **Others'**
  holds what other members work on (what people can see, and private items you were let in to). It is
  folded until you open it, and shows how many it holds. Each window remembers, per factory, what
  you folded.
- **•••.** Beside the name: **Invite People…** (admins) and **Settings…**.
- **One job, one row.** A worktree that a chat works in has no row: the chat's row stands for it, and
  names the projects it works in. The worktree has the chat's owner and
  access: when you make the chat Private, its worktrees are Private too.
- **Your projects.** Work on a factory in one of your projects is always under that project too,
  beside your own work in it, with the factory's mark. Your work on This Mac and on the factory
  shows in one list.
- **Your chats.** A factory chat that is not in a project is under **Factories** only. To see those
  in **Chats** too, turn on **Settings › Devices › Factories › Show factory work with my
  own**. The filter beside search has **Whose** (Mine, Everyone's, or one person), **Place** (This
  Mac, a computer or a factory) and **Group By** (nothing, place or person).
- **Marks.** Someone else's item shows their avatar at the start of its row. An eye means people
  can see it and not edit it, and a lock means it is private. A pin means **Kept on \<factory\>**: the factory keeps
  it and its cleanup leaves it alone. The words are in the tooltip.
- **Keep, Remind Me Later and Settle.** Right-click your own chat or worktree there: **Keep on
  \<factory\>** pins it (a chat's worktrees stay with it), and **Stop Keeping** takes that back.
  **Remind Me Later** and **Settle** work as on your own computer's chats, also from the row's buttons in
  the Inbox. The factory saves them, so they stay after a restart and on your other computers.
- **While the factory is offline.** **Settle**, **Un-settle**, **Archive…** and **Delete…** still work on its
  rows and in its chats. The row changes at once, and Beluga sends the change when the factory is
  back, also after a restart of Beluga. Under the factory's name, "2 changes wait"
  lists them, each with **Undo**. Before it sends one, Beluga looks at the chat again. If an agent
  works in it or something new happened, the chat stays and you get a notification. If a delete would
  lose work that is nowhere else, or the factory can't check it, the factory archives it instead.
- **Each member's own Sidebar categories.** One member can have **Settings › Sidebar categories** on
  and another off. Your app tells the factory your choice, with **Settle when a pull request merges**,
  **Settle idle chats** and the days until a settled chat is archived. They apply to your chats there,
  and to your own lists only. A member whose app is too old to say has nothing settled by itself.
- **Chats you were let in to.** Another member's chat or worktree that lets you in is in your **Inbox**,
  **Working**, **Later** and **Settled** too, by your own settings, with its owner's avatar. It stays in
  **Others'** under **Factories**. **Settle**, **Un-settle**, **Remind Me Later** and **Show Again Now**
  there are for you alone: the owner's lists, reminders and notifications don't change. Your settings
  never archive it. When the owner takes the access back, it leaves your lists. The factory needs a
  version of Beluga that has this: with an older one, these chats show only under **Factories**.
- **Runs on.** Starting work on the factory is the same as on This Mac: pick it under **Runs on**.
- **Work and Pod.** The factory's plans are in **Work › Plans**, and its whales in
  **Pod**, with the same marks. **Work › Queue** shows what runs and waits on the factory.
- **Phone.** The phone shows a factory in **Work**, on a tab of its own: its people, its chats and
  worktrees with their owners, and its queue. Its Chats list has only your own computers' chats, as
  the Mac does by default.

### The factory's worktrees

**Worktrees**, at the end of **Projects** in the sidebar, lists every worktree. The menu at its top picks
the place: this computer, another computer of yours, or a factory. **Manage Worktrees…** on the
factory's page opens it too. Each row shows whose the worktree is, what is not in main yet, its pull
request, when it was last active, and its size.

- **Ready to Clean Up** holds the ones you can put away: merged, with nothing new, or quiet for two
  weeks with nothing that is only there.
- **Kept** holds the old ones that stay, and says why. **Keep** on a row (right-click) makes cleanup leave it
  alone, and **Stop Keeping** takes that back.
- When cleanup archived something this week, a line at the top says how many. Each one says why under
  **Archived**, where you can restore it.
- A line under the list counts leftover folders: those of deleted worktrees and chats that nothing uses,
  with no git in them. **Remove…** names them first. On a factory, only admins see it.
- You can archive, restore or delete your own, and those you were let in to. An admin can do it for all.

### The factory's page

Open **Settings › Devices**, and click the factory's row. At the top are its name, your role and its
line, with **New Chat**, the one main action. Its **•••** has **Show in Sidebar**, and for admins
**Rename…** and **Update Beluga on \<factory\>…**, then **Leave \<factory\>…**. Admins also see who asks
to join there.

Below it the page has two sides.

**Mine** opens first. Nothing you change there affects anyone else:

1. **Work.** How many chats and worktrees are there, and how many run now. **Show in Sidebar** lists
   them, and **Manage Worktrees…** opens **Worktrees**.
2. **My Accounts There.** Your own agents and GitHub (see
   [Which account it runs with](#which-account-it-runs-with-and-signing-in-there)).
3. **My Tools There.** Slack, Linear and the rest, signed in as you (see [Tools there](#tools-there)).
4. **Its Models on This Computer.** Whether its local models are in your picker.
5. **Mailbox.** **Mailbox for Outside Friends**.

**Shared by Everyone** is the factory itself. Its admins change it, and members read it:

1. **People.** Who is in it and who is online. Admins have **Invite People…** here, and **•••**
   beside a name for **Make Admin**, **Make Member** and **Remove…**.
2. **Health.** Its disk, sign-ins and models, checked every few minutes.
3. **\<factory\>'s Own Accounts**, **Own Tools**, **Own Whales** and **Own Models.** What work that
   belongs to no one person uses.
4. **How It Runs.** **How Much Runs at Once**, **Upkeep** and Slack (admins), and **Set Up** (everyone
   reads it).
5. **Files.** **Browse Files** opens its project folders. A chat's or worktree's own files are in its
   **Files** tab.
6. **Desktop.** See and use its screen (see [Desktop](#desktop)).

## Who can see it, and who can edit it

Every chat, worktree, plan and whale on a factory has an owner. A new chat or worktree is
**Private**: only its owner, whom they let in, and the factory's admins see it. Its name, pull
request and messages are not sent to anyone else's app.

The button above the item has two permissions. The owner turns each one on or off:

- **People can see it.** Every member finds it and reads it.
- **People can edit it.** Every member can also write in it, each with their own account and model.
  This turns **People can see it** on too.

An admin can change them on someone else's item. The menu then says whose item it is, because the
change is for everyone.

What was on the factory before this rule keeps the access it had. A thread has the access of the
chat that started it. A chat that starts in Slack can be seen and edited by the team, because the
people in the Slack thread answer in it. A whale, and the factory's own work, start that way too.

The owner can also let specific people in.

**Knock.** When you can see an item and want to write in it:

1. Click **Knock**. The owner sees that you knocked.
2. The owner clicks **Allow** to let you in, or **Not Now** to say no.

Admins see every knock. An admin can also answer it.

**Agents on the factory** follow the same permissions. When you write in a chat, its agent finds and reads
the chats that you can see, and writes in, merges or archives only what you can.

Only the owner, the people the owner lets in, or an admin can stop, archive, merge, move or type
in a terminal on an item. The other buttons stay, and their tooltip says who can use them.

## Take a task, and Do It on My Mac

A plan on the factory has board tasks. One person takes a task and does it.

- **Take It.** Click **Take It** on a task nobody has. It becomes yours. Others see your name.
- **Start Here.** Click **Start Here** on a task you took. Its worktree starts on the factory, and
  people can see it.
- **Give Back.** Click **Give Back** and the task is free again. An admin can give back anyone's task.
- **Do It on My Mac.** Click this beside **Take It**. The factory gives you the task, and its
  worktree starts on your Mac. The team sees on the factory that you do it here, and how it
  stands as it moves. Your Mac needs the project. If it doesn't have it, Beluga says so.

When a task is done on a member's Mac, the factory shows where it is done, for example
**Theo on their Mac**.

## Several people in one chat

When people can edit a chat, each message runs with the model and the account of the member who
sent it. The conversation is one: the next member's agent goes on from what was said.

- The line above someone else's chat says which model and account its owner uses.
- The model selector in the message box is yours. A change there never changes another member's.
- Each answer says the model that wrote it, and whose account it ran on.
- A message you send while another member's turn runs waits for that turn to end.
- If you have no sign-in on the factory, your messages run with the factory's own account or a local
  model. They never run on the owner's account.
- Commits and pushes of a turn are made as the member who sent the message.

## Which account it runs with, and signing in there

On a factory, the model selector picks the model and the account it runs with in one click. It is
the same selector as on your Mac, in a chat on the factory, and in **New Plan** and **New
Pod**. Your pick is kept for each factory on your Mac, and the last pick is your default there.

Each agent's models are listed under the account they use there:

1. **Mine.** Your own sign-in on the factory. Work runs with your account there. If you haven't
   signed in there, the group is greyed out, with **Sign In…** beside it.
2. **The factory's own.** A Claude, Codex or OpenCode subscription or key the admin added for the
   factory. Work from anyone can run with it. If the factory has none, the group is greyed out
   and says so.
3. **On \<factory\>.** The factory's local models, such as *Lucebox · Qwen3 Coder*, on a tab of
   their own.

The model chip shows a small mark for the account: your avatar, or the factory's mark. Another
member's sign-in is never a choice.

**To sign in on the factory:**

1. Click **Sign In…** in the model selector, or open the factory's page (**Settings › Your
   Computers** › the factory's row) › **My Accounts There**.
2. On the agent's **My sign-in there** row, click **Sign In…**.
3. Open the page that appears, and sign in there.
4. Copy the code the page gives, paste it into Beluga in **Paste the code the page gives**, and
   click the button beside it.

**To sign out on the factory:**

1. Open the factory's page › **My Accounts There**, or click **Sign In…** in the model selector.
2. Click **Sign Out…** on the agent's **My sign-in there** row.
3. Click **Sign Out** to confirm. Your sign-in is deleted from the factory. Work there that runs
   with it waits until you sign in again or pick another account.

There are two accounts for each agent, one on each side of the factory's page:

- **My sign-in there.** Your own account. Only your work runs with it. Nobody else sees which
  account it is.
- **The factory's own.** The factory's account. Anyone's work can run with it. Everyone sees whether
  it is signed in; only admins see which account, and only admins sign it in or out. Beluga asks an
  admin to confirm first.

Signing in or out of your own account never changes the factory's own.

**Admins add the factory's own sign-in:** on the agent's **The factory's own** row in **Shared by Everyone**,
click **Sign In…**, confirm, and sign in on the page that opens.

**Admins add a local model:** the factory finds the model servers on its own computer by itself (see
[Use Its Models Here](#use-its-models-here)). To add another one, click **Add…** beside **Add a
Local Model** in **\<factory\>'s Own Models** on its page. Under **Add a local model on
\<factory\>**, type its **Endpoint** and **Model**, and click **Add Endpoint**. To remove one, click
the **x** beside it.

Each of the factory's own sign-ins says whether it is signed in, and as which account
(for example, "Signed in as k•••@example.com"). Only admins see the account.

**Admins sign out the factory's own Claude or Codex:**

1. Open **Settings › Devices** › the factory's row.
2. In **Shared by Everyone**, click **Sign Out…** on the agent's **The factory's own** row.
3. Click **Sign Out** to confirm. The factory runs the provider's own logout there. Work that runs
   with it waits until someone signs it in again or picks another account.

A factory can also keep its own GitHub sign-in. The factory uses it to clone projects and to push
work it makes for a project.

### Tools there

Slack, Linear, Figma and the other MCP servers can work on the factory too, also while your computer is
off. As with accounts, there are two of each: yours, and the factory's own.

**Add yours:**

1. Open the factory's page › **My Tools There**, and click **Add…**.
2. Click **Add** beside a tool. The list is what your Claude Code has on your computer. You can also type
   a name and an address.
3. Click **Sign In…** beside the tool, and sign in on the page that opens. If it needs a key instead,
   click **Set It…** and type the key. It is not shown again.

- **Only your own work uses yours:** your chats, your whales, and what the factory runs while your
  computer is off. Other members never see or use them.
- **No key goes along.** Beluga sends a tool's name and settings, never a key or a sign-in.
- **Some stay on your computer.** The list says why, for example because a tool reads files there. An
  agent on the factory can still ask for those while your computer is on (see
  [Use your own tools there](#use-your-own-tools-there)).
- **When you leave the factory,** Beluga deletes your tools there, and signs you out where the service
  allows it.

**The factory's own** are under **Shared by Everyone**. Admins add them, sign them in, turn them off and
remove them. Work on the factory's own accounts uses them: its own whales, and unlocked ones. A member's
work does not, unless an admin picks **Let Everyone's Work Use It** in the tool's **•••**. That work then
acts as the factory's account.

**When you and the factory both have one,** for example a Slack of yours and one that is open to everyone, your
agent can use both and tells them apart by name (`slack` and `factory-slack`).

- "Send it from my Slack" uses yours. "Post it as the bot" uses the factory's.
- When it isn't clear and the step sends or changes something, the agent asks you once in that chat.
- When only one of the two is there, or works, it uses that one without a question.
- It never changes to the other account because one failed. It says what failed.

**Before you sign in:** everything on a factory runs under one login. A teammate who can run commands
there may be able to read sign-ins kept on it (see [What a factory is not](#what-a-factory-is-not)).

**What doesn't work yet:**

- Copilot takes web tools only, not programs. Another agent takes web tools only when it says it can.
- Claude, Codex, OpenCode and Copilot leave the factory's own tools out of your work. Other agents have no
  common way to do that, so they may also show tools an admin set up in that agent on the factory.
- A tool that uses the older `sse` connection, or that only accepts apps it knows.
- Signing in from the browser version of Beluga on another computer. Use the app on your computer.
- The list comes from Claude Code. Add a server that only Codex has by its address.

### Your Chrome there

Work that needs a site where you are signed in can use a Chrome of your own on the factory, also while your
computer is off. The factory needs no screen, and nothing installed before.

**An admin installs it once, for everyone:** on the factory's page › **My Tools There** or **Shared by
Everyone** › **Chrome**, click **Install…**. It takes a minute or two. It installs Google Chrome, a screen
that needs no monitor, and the Claude extension. If the factory asks for its administrator's password, a
terminal opens in Beluga: type it there. Members can click **Ask an Admin**.

**Then each person sets up their own:**

1. Open the factory's page › **My Tools There** › **Chrome**, and click **Set Up…**. A window shows your
   Chrome on the factory.
2. Sign in to Claude in it, with the Claude account you use on that factory. Beluga notices it by itself.
3. Sign in to the sites your work needs, and click **Done**.

- **Only you open it,** and only your own work uses it. Admins have no way to it in Beluga.
- **It starts when your work needs it,** and stops after ten minutes without use. Your sign-ins stay.
- **Sites may ask you to sign in again,** as the factory is a new device for them. Nothing is copied from your
  own computer.
- **Leave your bank out.** Everything on a factory runs under one login, so a teammate who can run commands
  there may be able to read what your Chrome keeps (see [What a factory is not](#what-a-factory-is-not)).
- **Remove…** in its **•••** deletes it with every sign-in in it. Leaving the factory does the same.

Until you set yours up, an agent there asks for Chrome on your own computer, while that is on. The factory
has a Chrome of its own too, for its own whales: admins sign it in under **Shared by Everyone**.

It needs a factory on Linux, with Ubuntu, Debian or Fedora.

## The queue

Work on a factory waits in a queue when the factory is busy. Open **Work › Queue** to see it.

**Fair order.** The queue does not run first-come, first-served only. The next item comes from
the member who has the fewest things running right now. Among that member's items, the oldest
goes first. So one person with many tasks can't block everyone else. If nobody else is waiting,
that person gets every slot.

**Waits with a reason.** An item that waits says why, in plain words. For example:

- **Waiting: the factory runs 3 at once now.** The limit for the whole factory is full.
- **Waiting: each member runs 2 at once here.** The limit for one person is full.
- **Waiting: the local model is at its speed limit.** The model server is full.
- **Waiting: the factory is short of memory** (or processor time, disk speed or disk space).
  The factory waits until there is room again.
- **Waiting: others waited longer, or run less now.** It is next, after someone else.

Work also waits on a health problem. Beluga checks the factory's disk, its local model servers and
its sign-ins every few minutes. If the disk is too full, new work waits. If a model server stops
answering, the work that runs on it waits. If a sign-in is signed out or at its limit, its owner's
work waits, and Beluga tells the owner what to do. Work that is already running is not stopped for
these checks.

When memory is nearly gone, Beluga can ask the newest run to stop at the end of its current step.
That work goes back to the front of the line.

**Place in line.** An admin can move a waiting item with **Move to the Front**, **Move Up** or
**Move Down**. A member can move their own waiting items. Anyone can take their own item out of
the queue with **Cancel**. For a running item, the button is **Stop and Cancel**.

**How many run at once.** Admins set this in **How Much Runs at Once…**. The factory can find the
number by itself (the default). An admin can also pin a number, or set a ceiling that Auto never
passes. An admin can also limit how many each person runs at once.

**End states.** A run ends in one of these states:

- **Done.** It finished. It shows **Done overnight** if it ran unattended.
- **Stuck.** It stopped, and says why. Its work is kept. Someone can take it over.
- **Waiting for you.** It parked a question and needs an answer.
- **Failed.** It failed, and says why.

**Work › Queue** also shows what finished since yesterday.

### Unattended runs

**Unattended** lets a chat or worktree run overnight, while nobody is there.

1. Open the item's **•••** menu.
2. Click **Run Unattended**. Its owner decides this, not an admin.
3. Optionally, click **Draft Pull Request When It Ends**. The run then opens a draft pull request
   when it ends.

An unattended run follows these rules:

- Edits and commands inside its own worktree run without asking.
- Anything outside its worktree is refused, and noted. Examples: working in another folder, a
  merge, deleting a branch, or sending a file out.
- A question nobody answers is parked. The agent goes on with what it can do, and lists what it
  assumed. The run then ends as **Waiting for you**.
- If the same step fails again and again, or it makes no progress for a long time, the run ends as
  **Stuck**, with why. The queue moves on.
- At the end, the run commits its work on its own branch. If you asked for it, it opens the draft
  pull request.
- It keeps a `NOTES.md` file in its scratch folder. It says what it did, what it assumed, and
  what is left.

**Take Over.** You can take over an item from another agent or another sign-in.

1. Open the item's **•••** menu.
2. Click **Continue Here With…**, and pick the sign-in or model you want.

The conversation is kept. The same agent resumes its session. Another agent gets the recent
conversation with your next message. After a take over, the item is attended: it asks you when
it needs an answer. Only the owner, or someone the owner lets in, can take over an item.

## Moving work

You can move a chat to the factory, and move it back. Its conversation and its work move with it.

**To the factory:**

1. Open the chat's **Continue On ▸** menu.
2. Pick the factory's name. The chat is private there, until you let people see or edit it.
3. Pick what it runs with on the factory.

**Back to your Mac:**

1. Open the chat's **Continue On ▸** menu, and pick **This Mac**.

The place in the chat's message box (the factory's name, or **This Mac**) has the same choices. A pick
there moves nothing yet: the chat moves when you send your next message. Click the **×** beside it to
stay. **Continue On ▸** moves the chat at once.

If one of the factory's local models answered last, your agent on the other computer can't open that
model's session. It gets the recent conversation with your next message.

A chat that has no worktree moves as a chat, with its conversation and all the files in its folder.

Beluga moves the branch, the changes you have not committed, the scratch folder, and the
conversation, with its steps, pictures and pastes. The agent goes on in the same Claude Code or
Codex session. If the session can't move, it gets the recent conversation instead. The chat's
threads move with it. Secrets such as `.env` files stay behind, and so does what is too big: the
chat says how many files stayed, and the old copy is then kept. The project is made ready on the other side if it needs to be. A project with no git remote,
or one that the other side can't clone, is sent there
([A project the other computer doesn't have](machines.md#a-project-the-other-computer-doesnt-have)). The old copy is
archived once the new one is there. A link that drops on the way is waited for, and nothing is done
twice. If the agent is at work, Beluga asks if you want to continue
once its turn ends.

**Copy someone else's chat.** Open the chat's **•••** menu, and click **Copy to This Mac**. The
conversation, the branch, the changes that are not committed and the files come to your Mac. The copy
is yours. It has a branch of its own, and it runs with your model and account. The original stays on
the factory as it is. Files that hold secrets stay there too, and Beluga takes the tokens it knows out
of the conversation. You can copy each chat that you can see.

**Board tasks.** A task starts where **Settings › Devices › Run New Work On** says. Set it to
the factory, and **Start** on a task starts its worktree there, with your pick of what it runs with.
To move a started task, open its **•••** › **Move To ▸**, and pick the factory, another computer, or
**This Mac**. Its worktree moves as Continue On moves it, and the task stays yours.

**Threads.** Your agent can start a thread on the factory: say so in your words ("start a thread on
lucebox, with Qwen"). The project is made ready there. The thread shows in the chat's **Threads**
panel with its place and how it stands, and its answer comes back to the chat when its turn ends.
**Stop** in the panel stops it there.

**Run tests on the factory.** A chat on your Mac can run a command of its worktree on the factory:
its tests, or a build. Ask your agent to run it there. The worktree goes to the factory as it is now,
the command runs there in the queue, and the output comes back to the chat. Your agent can ask for
files to bring back too, such as a test report or a build. Beluga then deletes the temporary
worktree, unless you asked to keep it. A kept one shows **Kept on \<factory\>** in the sidebar, and
you remove it from the factory's page. Your changes are not committed for you.

### Mention a project

Mention a project of your computer in a chat on the factory, for example "in @transkribe fix the
readme". The chat can be a new one with no project, or a chat of another project. The project does
not have to be on the factory.

1. Beluga looks for the project on the factory by its git address. If it is there, also under another
   name, Beluga uses that one.
2. If it is not there, Beluga clones it with your GitHub sign-in there, or with the factory's own. It
   then makes it ready. The chat shows the step while it runs.
3. If the factory can't clone it, your computer sends the project itself. This is the case for a
   project with no git remote, a private repository that the factory can't read, and a host that it
   can't reach. You do nothing. The chat shows how much is sent, then the factory makes it ready.
4. The agent starts when the project is there. It works on it from the same chat.

Messages you write while it waits go after it, in order. **Stop** puts them back in the box.

- **Work you did not push.** See [Your version of a project](#your-version-of-a-project).
- **It can't come.** The chat says why and what to do. The agent does not start.
- **What is sent.** Only for a project you mention: its name, its git address without a password,
  how many files you changed and commits you did not push, an id for the project, its first commit,
  its last commit and the commits of origin that your work stands on. Then your work itself (below).
  `.env` files go only after you say yes (below). Other secrets are not sent.
- **Its `.env` files.** See [The project's .env files](#the-projects-env-files).
- **Who sees it.** The project is then one of the factory's projects, as with any project made ready
  there. You need to be able to write in the chat.

Both your computer and the factory need a Beluga version that has this.

#### Your version of a project

The factory gets the project from origin. If your main folder has changed files, or commits you did
not push, your computer sends that work too. The agent's worktree then starts from your version.

- **What goes.** The commits of the branch you are on that origin does not have, and your changes that
  are not committed, new files included. In the worktree your changes are there, not committed. Your
  other branches and your tags stay. Nothing changes in the project on your computer.
- **What stays.** Files that git ignores, and changed files that hold secrets. If a commit that you
  did not push has a file that holds secrets, nothing is sent and the chat says so.
- **What the chat says.** The branch, the commit, and how many commits and changed files came. If your
  work can't come, the chat says why, and the work starts from origin's version.
- **Others on the factory.** The project's main folder and its branches there do not change. The
  worktree gets a branch of its own, also in a project that works straight to main.
- **A worktree that has work in it** stays as it is. Its agent is told where your version is.
- **Size.** Up to 200 MB, compressed. If only your changes that are not committed make it too big,
  they stay and the commits go.

A thread or a board task that the agent starts does not start from your version by itself.

#### A project your computer sends

- **What goes.** Its branches and tags with their history. Your changes that are not committed go
  too, new files included. They arrive as one commit on a branch of their own (`not-committed/…`),
  and the agent is told how to use them. Nothing changes in the project on your computer.
- **What stays.** Files that git ignores, and changed files that hold secrets (`.env`, `.envrc`,
  keys, credential files). Its `.env` files go on their own, after you say yes (below). The chat
  says how many changed files stayed. A secret that is already committed is in the history, so it
  goes, as it does with a clone. Files in Git LFS stay too: only their pointers go.
- **Size.** Up to 200 MB, compressed. If only your changes that are not committed make it too big,
  they stay and the rest goes.
- **Mention it again.** Beluga sends only what is new, to the same copy. A branch only moves
  forward. If a branch has other work on the factory, it stays as it is and the chat says so. A
  different project with the same name gets a copy of its own. The same project sent from another
  of your computers gets a copy of its own too.
- **Stop, or a lost link.** A short break in the link does not matter. After about 90 seconds
  without your computer, the chat says that it went offline. Nothing half-made stays on the factory.
- **Take the work back.** The copy has no git remote, so the agent can't push or open a pull
  request, and it is told so. In the chat's **•••** menu, use **Continue On** and pick your
  computer. The branch, the changes and the conversation come back to the project they came from.
  If that branch has other work on your computer, Beluga keeps it under a second name and says so.
  Up to 64 MB of new commits can come back at a time.
- **Who can ask for it.** Your computer sends only a project that you mention in that message. The
  factory can't name a folder or another project.

A project with no commits, a shallow clone and a Plastic project can't be sent this way.

### The project's .env files

Most projects need their `.env` files to run, and git does not have them. When work of yours starts
in a new worktree on the factory, the factory asks Beluga on your computer for the files that the
worktree does not have. It is the same if you started the worktree, a board task did, or your agent
made it from a chat.

1. The chat asks you on your computer. It shows the file names only, never a value. It also says
   that everyone on the factory can read the files, because all work there runs under one login.
2. You choose **Send Once**, **Don't Send**, or **••• › Always for This Project**.
3. The agent waits for your answer. Then it starts, with the files in its worktree.

- **Always for This Project** counts for that one factory. A yes for your own computers does not
  count for a factory. **Settings › Devices › Env files sent without asking** takes it back.
- **The work is not blocked.** The agent starts without the files if you choose **Don't Send**, or if
  you do not answer in two minutes. It is told which files are missing, by name. You can still
  answer later, and the files then go to the worktree.
- **Your computer is off, or does not have the factory open.** The agent starts at once and is told
  that Beluga could not ask. Beluga asks again on your next message there.
- **Where the files go.** Only into your own worktrees, readable only by the factory's login. They
  never go into the project's folder, because every member's worktrees are made from it. Your next
  worktree gets them from your computer again. A file that is there is not replaced.
- **Not in a commit.** Beluga keeps the files out of git there. It does not send a file that the
  project tracks in git.
- **An admin's variables win.** If an admin set a variable for the project on the factory, it wins
  over the same name in your file. Your file gives the rest.
- **Never sent:** keys, certificates, and anything in folders such as `.ssh` or `.aws`.

Beluga does not send `.env` files to a Plastic project's task on a factory.

### Mention a place

Type `@` in a message to pick a factory you are in, or one of your computers. For example:
"@lucebox run the tests and bring the result back". The agent then runs that action there. The
mention does not move the chat. To move it, ask the agent, or use **Continue On**.

- If a person, a project or a worktree has the same name, the list shows `@factory:lucebox`.
- In a chat that runs on a factory, you can mention your own computer too. The factory's agent then
  knows which computer you mean. It can act there only if the factory can reach that computer. If it
  can't, the agent says so.
- **What is sent.** Only for a place you mention: its name, its id, if it is online, its local models
  and what it runs work with.

### What its agent can ask of your computer

An agent on the factory works there, but it can ask your computer for what it needs. It has one tool
for this, `user_computer`. It can list your projects, read a file or list a folder, run a command
in a project's folder, and use your own tools (Slack, Figma, your Chrome). The request comes back over the link your app keeps to the factory. **Your
computer decides each request.** It does not trust what the factory says about the chat or about what
you mentioned: it checks its own record of what you sent from there.

| What | What happens |
| --- | --- |
| Your projects' names, branches and git status | Sent |
| A file in a project you typed with @ in that chat | Sent |
| A file there that looks like it holds a secret (`secrets.yml`, `terraform.tfvars`, a password written in it) | You are asked, each time |
| Any other file or folder | You are asked. The card shows the exact path, and where a link leads |
| Any command | You are asked. The card shows the exact command |
| The names of your tools, and how to call them | Sent |
| A call of one of your tools | You are asked. The card shows the tool and its exact input |
| Your Chrome, with pictures of its pages | You are asked once for each message of yours |
| Push its branch with your git sign-in | You are asked, each time. The card shows the commits and the files |
| Save a file on your computer | You are asked, each time. The card shows where it goes |
| Continue its chat on your computer | You are asked. The card names the chat |
| SSH keys, sign-ins, `.env` files, git's own files, Beluga's folder | Never sent, and you are not asked |

- **Which chats.** Only a chat you wrote in from that computer, up to 12 hours after your last message
  there. After **Stop**, nothing more goes until you write there again. A message you write on another
  computer counts for that other computer.
- **What counts as a mention.** Only a project you typed yourself in a message box of the app. Text that a
  button or an agent sends does not count, nor does a message that waited while the factory was offline,
  or one from your phone. Files of the project are then asked for.
- **Whose run.** Only a turn that your own message started. When another member writes into the same
  turn, the agent loses access to your computer until your next turn. Another member's run never
  reaches your computer.
- **Always for a project.** On a file, it covers the files of that project that hold no secrets. On a
  command, it covers exactly that command, word for word, in that project. It is not a permission for
  other commands. A command with shell signs such as `;`, `|` or `>` has no Always. One with `*` or `$` is refused, because you would not see what really runs. Each Always is
  for one factory. The command still runs what your project says it runs: `npm test` runs the test
  script in your folder. Take an Always back in **Settings › Devices › What factories take
  without asking**.
- **Allow for this message.** On a command's card. The agent then runs any command in that project,
  as you, without asking. It ends after an hour, when you write in that chat again, or when you press
  **Stop**. Commands that name a secret stay refused. Use it only when you trust what the agent does.
- **Push its branch.** Ask the agent to "push this with my GitHub". Your computer reads the commits
  that came, shows them on one card, and pushes exactly those. It never forces a push, and never
  pushes to the project's default branch. Your own files in the project stay as they are. The card
  says when the branch changes the server's workflows, which run by themselves after a push. The new
  commits can be 2 MB at most.
- **Save a file.** It goes to your Downloads, or to a folder of a project. It never replaces a file,
  and never goes to a hidden folder. One file, 2 MB at most.
- **Continue its chat here.** Ask the agent to "continue this on my Mac". The chat comes when its turn
  ends, as with **Continue On**.
- **Your own tools.** See [Use your own tools there](#use-your-own-tools-there).
- **A file outside your projects** has no Always. You are asked each time.
- **Where the card shows.** In the chat's page on the factory, in your own chats, and in **Needs You**
  on your phone. If you do not answer in 5 minutes, the agent goes on without it. If you decline, the
  same thing is not asked again until your next message.
- **Pictures.** A picture that one of your tools returns (a Chrome screenshot, a Figma image) goes with
  the tool's answer, under the same Allow. It goes only when the run's model reads pictures: Claude's
  and Codex's own models, and a local model on Claude Code whose server says that it does, or takes a
  small test picture. Any other run gets a line of text in its place. Beluga leaves known keys out of
  text, but it can not leave them out of a picture. One answer has at most 4 pictures of 1 MB. Beluga
  makes a bigger one smaller, or leaves it out.
- **Limits.** Text files only, 128 KB of each. A command runs up to 2 minutes. At most 3 cards wait for
  each factory. One message allows 200 requests and 20 MB, pictures included.
- **Offline or asleep.** The agent hears it within seconds, and goes on with what it can do.
- **What the chat shows.** A line for what was asked for, and one for what was sent. What is sent stays
  in that chat, so everyone who can open the chat can read it.

Private keys and known kinds of tokens inside a file are left out. A secret with an ordinary name in an
ordinary file can not be recognized, so do not mention a project that holds one in a committed file.
**A command you allow runs as you, and can read what you can read.** Beluga refuses a command that
names a key, a sign-in or a `.env` file, but it can not know what a program does once it runs:
`grep -r password .` also reads `.env` files. Read the card first.

Both your computer and the factory need a Beluga version that has this.

### Use your own tools there

Ask an agent on the factory to "post this in Slack" or "look at my Figma file". It searches the tools
of your MCP servers, your claude.ai connectors and your Chrome, then calls the one it needs. **The call
runs on your computer**, through your own Claude Code. Your sign-ins stay there: the factory gets the
answer, never a token.

- **Always your own account.** Each member's turn reaches only that member's computer. If two members
  write in one chat, each turn uses the Slack account of the member who started it. A schedule, a
  whale or another member's turn gets none of your tools.
- **You allow each call.** The card shows the tool and exactly what it is given. **Always** is there
  only for a tool that its server says only reads. It covers that tool, whatever it is asked for, for
  that one factory. If you set that server up in another way, you are asked again. A tool that sends or
  changes something asks each time. On your phone, you open the card and read all of it before you allow.
- **After Stop**, no new call starts. A call that already runs can not be taken back.
- **Your Chrome.** One Allow covers the rest of that message's work, for an hour at most. The agent can
  open web pages, read them, click and type, signed in as you. It can not run JavaScript, read the
  network log or the console, upload a file, or open a page that is not http or https. It only uses a
  Chrome that is open on your computer, never another one signed in to the same Claude account.
- **Which servers.** The ones you set up for everywhere, your plugins' servers, and the ones of a
  project you typed with @ in that chat. A server that needs a sign-in is named to the agent, and you
  sign in on your computer.
- **Answers are text**, 64 KB at most. Pictures, also screenshots of Chrome, are left out. Known keys and
  tokens in an answer are left out too.
- **What you need.** Claude Code on your computer, signed in. The search opens Claude Code there for a
  short time, and uses none of your plan: no model runs.

The answer of a tool stays in the chat on the factory, so everyone who can open the chat can read it.

### Ready to pick up

When your computers are off, the factory can still run work for you: a Slack mention it took, a
queued run, an unattended run. When you come back, that work waits for you as a **Ready to pick up**
card in **Needs You**, on your computer and on your phone. Beluga also sends a notification. When
you open that chat on the factory, a strip under its header says the same thing, with the same two
buttons. While it moves, the strip shows what comes along.

- **Continue Here** moves it to the computer you pressed it on, with **Continue On**. The branch,
  the changes you have not committed, the scratch folder and the conversation come along. The
  factory's copy is archived. The chat then opens, ready for your next message. If its agent is
  still at work on the factory, the move waits until that turn ends.
- **Not Now** hides the card on that computer. The chat stays on the factory, and you can still
  move it later with **Continue On**.

Which chats get a card (the rule the factory keeps):

1. You are away while none of your devices is linked to the factory. Beluga counts you as away 15
   minutes after your last link went.
2. When you are back, each chat or worktree you own there that ran while you were away gets a
   card. It ran if its agent wrote anything in it after you went.
3. The card goes when the chat leaves the factory (it moved or was archived), or when a new turn
   starts in it there (you, or someone you let in, wrote in it).

Work the factory owns itself, or that someone else owns, never gets a card for you. Continue Here
moves what Continue On moves: a worktree, or a chat (with its worktree's branch and changes, or
alone as a chat). If the move can't be made, a notification says why, and the chat stays
on the factory as it was.

## Your agent using the factory

Your agent can work with the factory for you. These are the things it can do:

- see your factories, their queue, and what you may see on them;
- say if people can see or edit one of your items, and who may come in;
- knock on an item you can't edit, take a task, or give it back;
- make a whale on a factory, change it, lock or unlock it, run it and read its results (the whale tools);
- follow a factory's whale, or stop following it;
- move or cancel one of your own waiting items;
- run a command of your worktree on the factory;
- let one of your items run unattended, or read how an unattended item ended;
- continue one of your items with another sign-in;
- for admins: change the upkeep, read the Set Up checklist, install a tool, add a project, and
  change the mailbox.

Each of these asks you first, every time. Nothing happens until you say yes.

### Your agent and the factory's chats

Your agent can find, read, search and message the chats on your factories, as it does with the chats on
your computer. Say "send a message to the test chat on lucebox". You are not asked first, as with your
own chats.

- **Which chats.** It finds and reads each chat that you can see there. It writes only where you can
  write: your own chats, the ones you were let in to, and the ones that people can edit. The factory decides, with the
  same check as for your app. A private chat of another member is never named.
- **How the message reads.** It shows as a message from an agent in another chat, not from you, and it
  approves nothing. The run is on your account there. The name of the chat it came from shows only
  when nobody else can read the chat it goes to.
- **What the agent there gets of your computer.** Nothing more. Only a message that you write yourself
  lets it [ask your computer](#what-its-agent-can-ask-of-your-computer).
- **Limits.** The limits that stop loops between agents hold on both sides. A chat that others can
  write in, or that is not yours, takes at most 3 messages from your agents in 10 minutes.
- **Offline.** Nothing is sent and nothing waits. The agent is told which factory did not answer.

Both your computer and the factory need a Beluga version that has this.

## Whales and Follow

A whale can live on the factory. It runs there on its own schedule and events, also while your
computer is off.

**Make one.** In **New Whale**, set **Runs on** to the factory. Or ask your agent: "every night on
build-box, run the tests and read what failed with Qwen, else with my Claude". It starts paused.
**Move To ▸** takes one you have to the factory, and **Bring It Here** takes it back.

**It is on your own Pod page**, marked with the factory's name. You edit it, run it and pause it
there as any other, and its numbers go on your dashboards. Pick **On \<factory\>** in the project
menu to see only those.

**Whose account it uses.** Yours, unless you unlock it (below). Its chats and worktrees there are Private to you. Its steps
run with what you pick for each: your own sign-in there, the factory's own, or a local model, each
with its fallbacks. Another member's sign-in is never a choice and never used. Its scripts and
service calls get the project's variables as an admin set them there, and your git name and GitHub
sign-in there.

**Who sees it.**

| | You | Your team, when you share it | Your team, when you unlock it | Admins |
|---|---|---|---|---|
| That it exists | ✓ | ✓ | ✓ | its name and owner |
| Reports, numbers, how each run went | ✓ | members who follow it | members who follow it | |
| Prompts, commands, step outputs, chats | ✓ | | ✓, of its runs since then | |
| Change it, run it, pause it, turn it on | ✓ | | ✓ | pause and stop |
| Delete it, move it, lock or unlock it | ✓ | | | delete |

Beluga keeps to this table in its app, its agents and its phone. The factory is still one shared
computer: someone who runs commands there can read its files, also a whale's (see
[What a factory is not](#what-a-factory-is-not)). An unlocked whale's script is such a command.

A new one is **Only me**. **Who sees it › My team** lets members follow it: it is then one folded
line, **Shared by your team**, on their Pod page. Nothing else reaches them until they click
**Follow**. Then it is with their own, they hear of its results, and can put its numbers on their
dashboards. Take it back, and it leaves their page.

**Lock and unlock.** A new one is locked: only you change it. Click **Locked** on its page (or
**Unlock…** in its menu, or ask your agent) and every member of the factory can change it and run it,
from their own Pod page once they follow it. Its page says who changed it last. Two people can
change it at the same time: the second one is told, and nothing is lost without a word.

- **Unlocked, it uses nobody's sign-in.** Its steps run on the factory's own accounts and local
  models, and its git and GitHub are the factory's. "Your Claude" in a step becomes the factory's own
  Claude; if the factory has none, that step's next fallback takes over. Anyone there may write what
  it does, so it never runs as you.
- **What it ran before stays yours.** The team reads the runs made since you unlocked it.
- **Whales that work together go together.** If one starts another, unlocking or locking one does
  the same to the other: Beluga names it first. Taken back to your accounts, the one you looked at goes
  on, and the others wait, paused, until you turn them on. One that writes in a chat of yours stays locked.
- **A copy** of it is its maker's own, but also stays on the factory's accounts until they take it to
  theirs.
- **A chat it made keeps to it.** Whoever writes there, the agent reaches this whale only: not the
  writer's other whales, and nobody's computer.
- **Locked again,** members still follow it, without its insides. A run that waited its turn doesn't
  start, and a webhook gets a new address (the factory's own way, which an admin chooses under
  **Change Address…**; see [webhooks](sentinel.md#triggers-trigger-kind)). It stays on the factory's
  accounts, and on the factory, until you have looked over its steps and click **Use My Accounts**.
- **What it spends** on the factory's key counts to your daily limit.

**When you were away.** Your computer keeps a copy of each: its runs, reports and numbers. When it is
back, it takes what it lacks: each run once, by its id. One notice says what you missed. A factory
keeps the last 200 runs of a whale, so older ones are gone from the list after a long time away;
its numbers are kept for two years, and all of them come. While the factory can't be reached you can
still read the copy. A change then says that nothing changed.

**When you leave the factory,** your locked whales there stop, and an admin gets them with their runs, paused. The
unlocked ones go on, as they use nothing of yours.

**An older factory** (before this) runs a whale on its own account and shows it to everyone, so
your app doesn't make one there from an agent: an admin updates Beluga on it first.

How it works: `src/factory/sentinel-rule.ts` (who may do what), `sentinels-here.ts` (the factory's
side), `sentinel-mirror.ts` (your computer's copy, in `~/.beluga/factory-sentinels`, never in
`sentinel.json`) and `src/core/sentinel/sync-model.ts` (what goes over, and what a teammate gets).

### The factory's own whales

A whale can belong to the factory itself, and to no member. In the **•••** of one of yours that lives
there, click **Give to \<factory\>…**, and confirm.

- It uses only the factory's own accounts and [tools](#tools-there), never yours.
- Every admin can change it, run it, pause it and delete it. Members can follow it: they see its
  reports and numbers.
- It stays when a member leaves.
- The whales it works together with go with it.
- You can't take it back. Duplicate it first to keep one of your own.
- What it ran before stays private, also from the admins.

The factory's page lists them on **Shared by Everyone**.

### When something is wrong there

A whale on a factory finds out by itself why its work doesn't go on.

- **Before a run,** Beluga looks whether the tools and the Chrome it uses there are ready.
- **What Beluga can put right, it does:** it starts your Chrome again when it is stuck, and tries a tool again
  that didn't answer. Then the whale runs once more. It tries the same thing twice at most in half an hour.
- **What only you can do is one card** on the Pod page, with one button, such as **Sign In to Slack…**. It is
  one card however many whales wait. Your phone tells you too. Once it is done, they go on by themselves.
- **What only an admin can do,** such as a full disk, goes to the admins.
- **When nothing there explains it,** the whale thinks about its own run: it tries once more, changes a small
  thing about itself, or tells you the cause in its run.

A whale never signs in, types a key, installs a program or changes who may do what.

### While your computer is off

The factory keeps your own whales going while all your computers sleep or are off. When you are the
factory's only admin, it does so by itself: Beluga tells you once. On a factory with another admin,
the Pod page asks you once, because its admins could read what your whales do there. The factory is then in
the list **Where my whales run**, at the end of the Pod page (see
[Your whales follow you](machines.md#your-whales-follow-you)). Take it out of the list to stop it. It then
stays out.

**A factory can come first.** Put it above your computers, and it runs your whales also while they are on.
One that changes something comes back to your computer only once the factory has let go of it. With more
than one factory in the list, only the first one is used. An older factory only takes over when your
computers are off: the list says so.

A whale's agent steps run on your own sign-in there, never on the factory's shared accounts. Sign in
to your own agent on the factory for those. A whale with only scripts, service calls or numbers needs
no sign-in.

What a whale works with goes along: the files in `work/` in [its own folder](sentinel.md#its-own-folder),
up to 2 MB, never one with a secret's name. What it makes or changes there comes back with its runs.

You don't have to do anything else. When your computer is back, what they did is there as if your
computer had done it: the runs with their reports in each history, what they said in their chats at
the time they said it, and their numbers on your charts. A small factory mark on a run says where it
ran. You hear of it in one line. A question, or a merge that waits for your yes, waits for you.

Its 9:00 stays yours: a schedule and a day go by the time zone of your computer, wherever the factory
is. Runs per day count on both together. One that thinks by itself does so there too, but only looks,
and not when your own five-hour window there is nearly used up or can't be read. A run's files come
along whole; a document too big to bring stays behind, and the run says so.

**Some wait for your computer.** Click **… can’t run here** beside the factory to see them, each with why:

- one that listens to your computer, that a webhook starts, or that watches what happens in Beluga;
- one that writes in your chats or to people, or works with your tasks;
- one that reads files on your computer, or uses something that runs on it;
- one whose model runs on your computer only;
- one that uses a tool you haven't signed in to there, or your Chrome;
- one that works together with one of these.

**Something is missing on the factory.** It may not have a project, a variable, a program or a
sign-in that your computer has. Beluga looks for the variables that a script names in its code, too, and for the
project's database. That is no failure: nothing is said, and your computer does that run
when it is back. After two in a row the factory leaves that whale alone until you change it, or
until the factory has something new. Set the variables it needs for the project there: values never
leave your computer.

**Nobody is there to say yes.** When an agent there needs a permission, a run that only looks stops,
and your computer does it when it is back. One that changes things is refused that step and goes on
without it. A question gets the answer that nobody is there; what only you can say, it asks you in its
chat.

**Nothing runs twice.** A time on a schedule runs on one of the two. A whale that changes things
(Work or Ship access) goes to the factory only when your computer says that it goes: it is quit, shut
down, or a Mac goes to sleep. A lost network alone doesn't move it. Back on, it waits for the
factory's word first. If the factory can't be reached then, those wait until it can, and the setting
says so. The same when you turn the setting off, or pick another factory, while the first one may still
have them: they wait until it has answered. A factory that hears nothing from your computer for thirty
days lets go of them, so they never wait longer than that. **Run Now** always works.

**Who sees it.** Nobody there: the copies are on no list and no page of the factory, for its admins
neither, and a run's chat is deleted once your computer has the run. A worktree with work in it stays
there as yours, as any other of your worktrees on the factory. The factory is still one shared
computer (see [What a factory is not](#what-a-factory-is-not)).

With several computers of yours, the factory starts only when none that keeps the whale is on. A
computer with an older Beluga doesn't know this setting and can't tell the factory when it is on, so
what it keeps too isn't covered, also for a week after your other computer last saw it. An older factory
can't do this: an admin updates Beluga on it first.

#### They answer from there too

Your whales can post their reports and answer on Slack, GitHub, Linear, Discord and Telegram while your
computers are off (BLG-1939). Turn on **Answer when my computers are off**.
It is under the factory in **Where my whales run**, and on a whale's page under **Where else I am**. It is
one switch for all your whales, and it is off at first. Only you turn it on, on a screen of your computer.
No agent, run, phone or outside tool can.

**The factory then has keys.** It gets the connections that your whales use: the tokens of your bots, your
Linear key, the tokens of your whales' own Slack users, and @Beluga's bot token when a whale reports to a
channel. The admins of the factory could read them. It never gets the Slack key that makes apps. The keys
are in a folder for each member (`~/.beluga/factory/cover/talk`, 0600), and on no screen there.

**The keys go** when you turn the switch off, pick another factory, leave, or are removed, and when your
whales' copies go. When the factory can't be reached then, the switch says so until it has answered.

**What it does there:**

- A run that ends well posts its report to its channel, once.
- A question from you: the whale looks at it there, on your own sign-in, and answers. This counts as none
  of its own thoughts. When you want its job done now, it runs, and the answer is that run's report.
- What takes more than looking, it doesn't do there. It says "I'll do that when your computer is back".
  Your computer then does it once, and answers in the same thread. The same when you aren't signed in to
  your agent there, or your five-hour window is nearly used up.
- A question from somebody else gets the usual answer from its last reports, on your own sign-in.
- **GitHub** needs your own GitHub sign-in on that factory (**My Accounts There**), as the same user. It
  never uses the factory's or another member's. Without it, GitHub waits for your computer.
- A whale that is asleep, or needs your computer, stays as it is: it says that it answers later.

**Never from two places.** The factory talks only while none of your computers is on. When one says that it
is here, the factory stops before it answers that. Your computer listens only after that word, or after
about a minute without one. A question that was half done goes to your computer. An answer that was just
going out counts as said: a cut line can lose one, but never gives two. When your computer is on but can't
reach the factory for three minutes, both can hear a message. Each then looks for an answer in the thread
before it posts (GitHub, Linear, Discord). Slack and Telegram give each message to one of them only.

**What comes home.** The conversations are in each whale's own chat at the time they were said, marked with
the app, the place, who wrote, and the factory. The factory keeps them until your computer has them on its
disk. What comes from there counts as written outside Beluga, never as typed by you.

**A report that nobody could post** goes to its channel when your computer is back, with when it ran, also
when this switch is off. At most the newest three for each whale; the ones before them are one line. None
is older than a day. See [Slack](slack.md#its-reports-in-a-channel).

An older factory can't do this: the switch says that an admin updates Beluga there first. A whale that
lives on a factory (not a copy that covers) is still talked to in Beluga only.

Code: `src/factory/talk-here.ts` (the factory: one part for each member, with the connectors that your
computer runs), `talk-home.ts` (your computer), `src/core/sentinel/cover-talk.ts` (what they tell each
other, `sentinel.coverTalk`), `cover-talk-keys.ts` (which keys go), `thinker.ts` (`asked`).

How the cover works: `src/core/sentinel/cover.ts` (the rules: what may go, when the factory takes over, which
side runs a slot, what is only missing), `cover-model.ts` (what the two tell each other),
`src/factory/cover-home.ts` and `cover-kept.ts` (your computer's side) and `cover-here.ts` (the factory's: standby copies
in a `Sentinels` of their own, in `~/.beluga/factory/cover`).

## Slack

A factory can run your Slack mentions. If your team has a factory, a mention can run there. Say
"on build-box" in the mention, for example. It keeps running even when your Macs are off.
The full steps are in [Slack](slack.md).

## Your dev servers

A dev server that runs in your worktree on a factory opens at `localhost` on your computer, with
hot reload. While you have the factory open in Beluga, the worktree's **Background** tab lists each
server, with **Open** at `localhost:<port>`. It uses the same port when that port is free on your
computer. When it isn't, it uses the next free one, and the tab says which.

- You get the servers of your own chats and worktrees, and of those whose owner let you in. When
  the owner takes that back, the open pages stop too.
- A teammate's Open chat opens its servers on your computer only while its agent works for you: from
  your message there until somebody else writes in it. Otherwise they would take ports that your own
  servers need. To have them all the time, ask its owner to let you in.
- When chats of several members share one folder (a project's main folder), its servers open for
  nobody, because the factory can't tell whose they are. Run the server in a worktree.
- The factory checks each connection again. It never opens another port of its own.
- You can't share a port of your computer with a factory.

## Use Its Models Here

A factory can keep a local model server on its own computer, such as Ollama, a llama.cpp server,
vLLM or LM Studio. The factory finds it by itself: when it starts, and every few minutes, it looks
on its own `127.0.0.1` (Ollama's port and the usual ports of OpenAI-compatible servers). An admin
can name another port, and save a key for a server that needs one: on the factory's page, click
**Add…** beside **Add a Local Model**, then use **Model servers found on \<factory\>**. The key
stays on the factory. It never reaches a member.

Each model it finds is named after the factory, such as **Lucebox · Qwen3 Coder**:

- **Work on the factory.** In the model selector of a chat on the factory, its models are on the
  **On \<factory\>** tab. The first message already runs on the model you pick.
- **Work on your Mac.** The models are in the picker under **Local model** too, for chats that run
  on your Mac. Codex and OpenCode list them in their **Local models** group too. You set up nothing.
- It is on by default. To turn it off, open the factory's page, and turn off **Use Its Models
  Here** under **Its Models on This Mac**.
- While the factory is offline, its models stay in the picker, greyed.

Beluga carries each request to the model's port over Beluga's own end-to-end link. The factory
opens a request for a model only to the ports of its own local models, on its own `127.0.0.1`. A runner on another computer of the network is not offered. The details
are in [Local models](local-models.md#a-computers-models-use-its-models-here).

## Desktop

A factory on Linux can show a full desktop, and you can use it from your Mac. The steps are in
[Your computers](machines.md#desktop). In short:

1. Open the factory's page, and find **Desktop**.
2. If it says **Not Set Up Yet**, an admin clicks **Set Up Desktop**. Beluga installs TigerVNC and
   Xfce there. This takes a few minutes.
3. Click **Open Desktop**, then pick **View Only** or **Control**.

Control passes to you after a short notice. The desktop stops after two hours with nobody using
it. The desktop works on Linux only.

## SSH

You can open a terminal on the factory from any terminal or editor:

```bash
ssh build-box.beluga
```

`build-box` is the factory's name, in lower case, with dashes. Beluga sets this up for you. The
steps are in [Your computers](machines.md#ssh). No port is opened on the factory.

## The phone

Your phone shows your factories under **Work**. It shows each factory's members, its chats and
plans, its queue, and what each one runs with.

Your phone also shows the things that wait for you as **Needs You** items: a knock on your item,
a join request (for an admin), a question a run parked, a result from a whale, and your work
that is **Ready to pick up**. A health problem sends no notification: it shows on the factory's page. You can answer a knock and a join request
there, and press **Continue Here** to move your work to your computer. You can also use **Continue Here With…**
and turn an item's **Run Unattended** switch on or off.

The phone has no admin settings. Desktop and SSH for a factory are set up on your Mac, not on
the phone.

## Updates

An admin updates the factory from its page. Click **•••**, then **Update Beluga on \<name\>…**. Pick
what to install:

- **The latest release.** Beluga's newest stable version, from GitHub. The sheet says if there is one
  newer than what the factory runs. If there isn't, there is nothing to install.
- **Beluga Pre built on This Mac** (or **Beluga built on This Mac**). A server build you made on your
  own Mac. Beluga sends it to the factory over its link and installs it there. To make one, run
  `npm run build:pre` in `packages/mac` first.

Then click **Update**. The factory updates only when nothing runs there: no agents at work, no programs
in terminals, and no commands from members' computers. If something runs, the sheet says what. Nothing
new starts while it updates, and waiting work keeps its place. Beluga there then starts again by
itself. If the new version can't start, the version from before comes back, and the sheet says why.

**Two channels side by side.** Beluga Pre is a separate install with its own folder, service and
invites (`beluga-pre://`). It can run on the same server as Beluga without touching it. To set one
up, run `sudo BELUGA_CHANNEL=pre sh install.sh <file>`, then `sudo beluga-pre factory setup`. Beluga
Pre opens `beluga-pre://` invites, and Beluga opens `beluga://` ones. See
[Beluga Pre](updates.md#beluga-pre).

An admin can also let the factory update by itself. Open **Upkeep…**, and turn on
**Update Beluga by itself, when nothing runs**. Beluga looks for a newer release on GitHub about once an
hour. It updates only when there is one and nothing runs, then starts again by itself. If an update
fails, it tries that release again a day later, and says why in the factory's room.

**Upkeep** is also set in **Upkeep…**, by an admin:

- **Clean up finished work.** Finished work is archived after a week, two weeks or a month with no
  activity. Beluga archives a worktree only when nothing would be lost: its changes are committed, and
  its commits are pushed or merged. It never archives one whose chat or thread is at work or waits for
  you, one with an open pull request, one you kept, or one that another tool made. An archived worktree
  stays in the archive, and you can restore it. When cleanup keeps an old worktree because it has work that
  is only there, it says why in that worktree's own chat.
- **Keep free on disk.** New work waits when the disk has less free than this.
- **Daily backup.** Choose a folder on the factory. Once a day, Beluga saves the factory's own
  settings there: its name, its members, who owns what, the queue and its limits, what each item
  runs with, and its upkeep. Sign-ins, tokens and invites are never saved in a backup.
- **Daily spend per person.** Limit what each person spends on the factory's own keys each day.
  The presets are no limit, 5, 20 or 50. Subscriptions are not counted.

## When a factory stops answering

If the factory's computer is on but Beluga there stopped, an admin can start it again from the app:

1. Open **Settings › Devices**, then the factory.
2. Click **Repair Over SSH…**. It shows while the factory is offline.
3. Check who to sign in as, for example `admin@build-box`. Use an account that may use `sudo`, or the
   one Beluga runs as. Beluga remembers it for next time.
4. Click **Repair**. If SSH or `sudo` asks for a password, type it in the terminal in the sheet.
   Beluga doesn't keep it.

If an update broke off halfway, the repair puts the version from before back first. Chats, people and
settings stay. If Beluga already runs there, it asks before it restarts it.

## Removing someone

An admin can remove a member:

1. Open the factory's people list.
2. Click **Remove** beside the member's name, and confirm.

The member's devices are cut off from the factory at once. They can no longer reach it.

## Lock it to your company's Tailscale

A locked factory can be reached only over your company's Tailscale network (its tailnet), and only
by a member whose Tailscale login is at your company's domain. When someone leaves the company and
loses their company login, they lose the factory at the same moment. Nobody can loosen the lock from
Beluga, an admin included. Only the device's administrator can change it, with `sudo` on the device.

### Set up a new device from nothing

Do these steps in a terminal on the device: at its own screen, or over ssh. The commands that change
the lock need `sudo`. An agent can't run them.

1. Install Tailscale and join the device to the company tailnet: `curl -fsSL https://tailscale.com/install.sh | sh`, then `sudo tailscale up`.
2. In the Tailscale admin console, open **Machines**, find the device, and click **Disable key expiry**.
3. In the same place, click **Edit ACL tags** and give it a tag (for example `tag:factory`). Then it
   belongs to no one's login, and it stays when the person who set it up leaves.
4. Set Beluga up as a factory: `beluga factory setup`.
5. In the Tailscale admin console, open **Access controls**. If your rules list the ports that people
   may reach on this device, add `tcp:7643`: members reach a locked factory on that port. Beluga
   refuses to lock while the rules let nobody reach it. `--anyway` locks it all the same.
6. Lock it: `sudo beluga factory lock --tailscale --domain company.com`. Add `--tailnet <name>` to
   accept only your own tailnet. To accept more than one domain, separate them with commas. When
   `sudo` can't find `beluga`, run `sudo "$(command -v beluga)" factory lock …` instead.
7. Check the whole device: `beluga factory lock check`. It lists what still listens beyond the
   tailnet (the ssh server, a model server, any other port), each with the one line that closes it.
   It changes nothing.
8. Turn on the firewall part: `sudo beluga factory lock harden`. On Ubuntu it shows the `ufw`
   commands it will run, asks, and then lets in only the tailnet. It does not change the ssh
   server's or the model server's own settings: it says those lines, and you run them. After it, ssh and
   web pages on the device open only over Tailscale, so connect over Tailscale first.
9. Run `beluga factory lock check` again. When it says nothing listens beyond the tailnet, invite people.

On macOS and Windows, `check` works the same, and `harden` gives the lines to run by hand.

### From the app on the device

When a screen and keyboard are plugged into the device and the Beluga app runs there, you can do
steps 6 to 9 without typing a command:

1. In the app on the device, open **Settings › Devices › Factory**.
2. Check the company domain. Beluga suggests the one from this device's Tailscale login.
3. Click **Lock This Factory…**. Read what changes, and click **Lock**.
4. Type an administrator's password in your system's own prompt. Beluga never sees it.
5. Click **Check the Device**. To turn on the firewall, click **•••** and then **Harden…**.

**Remove the Lock…** is also behind **•••**. The page shows only in the app on the device itself.
In a member's app, and on the factory's remote Desktop, the page can't change the lock. A device with
no screen has no page: use the commands above over ssh. On macOS and Windows the page shows the command to run.

### What members see

- The factory's pane in Settings and its Upkeep sheet show the lock in one line, for example: *Only through
  company.com's Tailscale. Set on the device on 19 Dec 2026. Only the device's administrator can change it.*
  There is no button for it. The phone shows the same line.
- The health line says **Locked**, and says when a port is still open on the office network.
- The Join sheet says the factory needs the company's Tailscale, with the tailnet's name, before Join.
- When your computer is not on the tailnet, the app says **Turn Tailscale on to reach \<name\>.**
- The mailbox for outside friends is off while the factory is locked. Its switch says why.
- Public browser access (`beluga web --public`) is off. Browsers come in only over the tailnet (`beluga web --tailscale`).

### When someone leaves

When a member's Tailscale login is gone from the tailnet, the factory refuses them at once. Then it
removes them with the usual cleanup: their devices are cut off, their sign-ins, GitHub token and
ssh keys are deleted, their work goes to an admin, and their mail is deleted. The admins get one
notice. That person could read what the factory holds, so change these:

1. The factory's own API keys.
2. The projects' variables.
3. The Slack tokens.
4. The factory's GitHub sign-in.

### Who can undo it

Only the device's administrator can change or remove the lock: `sudo beluga factory unlock`, in a
terminal on the device or over ssh. Whoever holds that password is the root of the lock.
`beluga factory lock status` shows the lock to anyone, from anywhere.

### What it doesn't cover

- A secret a person already saw. Change it.
- A program someone left running on the device. Look at what runs there.
- A copy on their own computer: files, worktrees or sign-ins they took before they left.
- Other ways into the device that `beluga factory lock check` can't see, such as a remote console card.

## Leaving

To leave a factory:

1. Open **Settings › Devices** › the factory's row, click **•••**, and click **Leave \<name\>…**.
2. Click **Leave** to confirm.

You stop seeing the factory's chats, plans and queue, and your work there stops. A teammate can
invite you again. The last admin can't leave.

## What a factory is not

A factory is a shared computer. Read this before you add one.

- **Everything on a factory runs under one login.** Every run there uses the same user account
  on the computer.
- **Teammates there can read its files.** That includes files in another person's worktree.
- **Teammates there can read the variables sent to it,** and any sign-in kept on it.
- **A sign-in you add there is kept on the factory.** Other people's work can run with the same
  computer, so a sign-in on it is only as safe as the people who use the factory.

Use a factory with people you work with. Do not put a secret there that you would not show them.
For how the factory keeps its files and sign-ins, see [Security](security.md#factory).

## On macOS, Windows and Linux

A member can use a factory from any of the three systems. These differences apply.

| | macOS | Windows | Linux |
|---|---|---|---|
| Join a factory, work there, knock, take a task | Yes | Yes | Yes |
| SSH config folder | `~/.ssh/beluga` | `%USERPROFILE%\.ssh\beluga` | `~/.ssh/beluga` |
| Adds one line to your `~/.ssh/config` | Yes | Yes | Yes |
| `ssh <name>.beluga` | Yes | Yes | Yes |
| Start Desktop | For a factory that runs Linux | For a factory that runs Linux | For a factory that runs Linux |
| Main shortcut key | ⌘ | Ctrl | Ctrl |
| Be a factory | Yes, as a launchd service | No, a factory needs a login service Beluga can install | Yes, as a systemd user service (the first target) |

A factory itself must be Linux or macOS. Set Up a Factory over SSH refuses other systems.

The shortcut keys are listed in [Beluga on Linux and Windows](linux-windows.md).

### What the factory needs on Ubuntu

- Ubuntu 20.04 or later, with curl and git (`sudo apt install git curl`).
- Beluga installed, as [Beluga on a server](headless.md) describes.
- A Claude subscription, or a sign-in for an agent you want on the factory. See
  [Signing Claude in on a server](headless.md#signing-claude-in-on-a-server).
- systemd, which Beluga uses to keep itself running. Lingering must be on for it to run after
  you log out. Beluga turns it on when it can.
- Administrator rights, only for the tools that need them (Docker, the SSH server, and the
  desktop packages). Beluga shows the command for each one, and the admin runs it.
- For **Start Desktop**: TigerVNC and a desktop session (XFCE). Beluga can install them.
- For **SSH**: the SSH server, which **Set Up…** can install.
