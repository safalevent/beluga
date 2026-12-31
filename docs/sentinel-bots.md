# Your pod: whales that work for you — design (BLG-1790)

> **The words (BLG-1819).** People see **Pod** (the place, and all of them together) and **a whale** (one of them; dolphins are small whales). The code, the files in `~/.beluga/sentinel`, the API (`sentinel.*`), the agents' tools (`sentinel_*`) and the links (`sentinel:<id>`) keep the older word, so nothing kept or shared had to change. ⌘K, Settings' search and your agent still understand “sentinel”. This document says sentinel where it speaks of the code.

A sentinel is a small companion that works for you. It has a face, a name and a chat of its own. You tell it what you want in plain words, and it sets itself up. It reports back in its chat, asks when it needs you, and sleeps until you turn it on. Its steps, runs, data and limits are one level deeper, in **Details**.

The engine did not change. Triggers, steps, runs, kept numbers, access, limits, factory copies and the safety rules are the ones in [Sentinel](sentinel.md). This document covers what is new on top.

## 1. Who a sentinel is

| Field | What it is |
|---|---|
| `name` | What it does ("Morning brief"). As before |
| `bot` | What you call it, how it looks and how it is with you: `{ name, species, tint, wears?, manner? }` |
| `madeBy` | The sentinel whose chat made it |
| `uses` | More projects whose variables it may use (none: its steps' own) |
| `remember` | Days it keeps its runs (none or 0: everything) |

- **Names.** Each one gets two words: a made-up way of being, and a name (Combobulating Bob, Plucky Doris). `bot-names.ts` has 72 ways and 80 names, which make 5,587 pairs of 18 characters at most. Nobody here has the same pair, and while there are enough words, nobody shares one of the two. Click the name to change it. Your agent finds a sentinel by what it does, by its whole name, or by one word of it (“ask Bob”) while only one answers to it. A name a sentinel has stays.
- **Looks.** Nineteen whales and dolphins, fourteen quiet colours, and eleven small things to wear. A new one gets the animal there are fewest of, in that animal's own colour unless many here have it. The small palette on its portrait opens the picker (`LookPicker.tsx`): its name, its shape, its colour and what it wears, with **Another Name** and **Surprise Me**. The New Whale page has the same picker, so you can choose before it exists.
- **What it wears** suits its job, by the words the job is told in: a hard hat for tests, headphones for an uptime watch, glasses for a brief (`wearsFor`). A new one puts it on when it gets its first job. After that only you change it.
- **From before.** A sentinel made before this gets a character when Beluga starts. Nothing else about it changes: not its steps, schedule, on or paused state, runs, numbers, or `updatedAt`. The character is worked out from its id, so your other computers give it the same one. The pod says so once (`bot/Moved.tsx`): they are whales now, with the same jobs and everything kept.
- **Its personality** (`personality.ts`). Ten ready ones, picked and never written: Friendly, To the point, Cheerful, Calm, Careful, Curious, Coach, Dry, Cheeky, Storyteller. Each is known by the same news told its way, so the picker shows it speaking, not a description. A new sentinel gets the one fewest have. One from before has none, which is Friendly: it talks as it did. It says how it is in About › **How I am**, where one click changes it, and its agent goes by it in everything it writes (`mannerLines`): the tone and what it notices, never the facts. When something is broken, every personality is plain first.
- **On an older factory.** A copy with no `bot` gets one from its id (`botOf`).

The code is in `src/core/sentinel/bot.ts` (pure and browser-safe).

## 2. The characters

They are small whales and dolphins that swim past. You see them from the side, and they look where they are going, never at you. One hand drew them all: a thin outline a shade darker than the animal, matte colours, small plain eyes, flippers left open at the top, and the curl where a smile begins. The silhouette, the fin, the mouth and the markings are each animal's own.

The drawings are data in `src/shared/creature/`, and the desktop app and the phone draw the same animal from it:

| File | What it holds |
|---|---|
| `rigs.ts` | Each animal: its body, fin, tail, flippers, pale side, markings, mouth and eyes, and where a hat sits |
| `palette.ts` | Each colour twice, for a light and a dark page. On dark, pale coats are a little deeper so they do not glare, and dark coats are lifted, with a lighter outline, so they do not sink into the page |
| `wears.ts` | What they wear, drawn once for all of them, and the words that pick it |
| `draw.ts` | One look and one mood as a list of layers, from back to front |

**Two sizes.** In a big place you see the whole animal. In a small one (beside a message, in the sidebar, on a tile) you see its face close up, in a little water of its own colour (`CreatureFace`).

**A look from a newer Beluga** that this one does not know is drawn plainer. The name stays (`lookOf`).

| Mood | When |
|---|---|
| Asking | It asked you something, or a run waits for your Merge |
| Working | A run goes, or it answers you |
| Sorry | Its last run failed, it stopped after failures, or it cannot watch |
| Asleep | You paused it, or it was never turned on |
| Happy | A run went well in the last ten minutes |
| Idle | Anything else |

**Motion costs almost nothing.** An idle character holds still. One shared clock gives a turn (a blink, a flick of the tail, a look around) to one animal at a time, so thirty cost what one does (`packages/mac/src/sentinel/bot/life.ts`). Only animals on screen get turns. The clock stops when you look at another window, in Low Power mode, and with reduced motion. Only working and sleeping animals loop.

## 3. Its chat

Each sentinel has its own conversation, kept with the Sentinel chat's (`src/core/sentinel/chat.ts`). Its id is made from the sentinel's, so its address is known before anyone writes in it. It is never the open general chat, it does not count in the chat limit, and it goes when the sentinel is deleted.

**What its agent knows** (`bot-prompt.ts`): who it is, its whole definition, its last 15 runs, what it keeps, the dashboards, and how sentinels work. It speaks as itself, in the first person.

**What it says without being asked** (`bot-voice.ts`). No agent runs for any of this:

- **Hello**, when it is made with something to do. It says who made it.
- **What a run found**. A script that keeps a number says nothing each time, because its tile shows it.
- **Why a run failed**, in Beluga's words, when it couldn't look into it (see It mends itself).
- **A question** with two to four answers to tap. A run asks with `sentinel_ask_user`. The question shows in the chat, in the pod, as a notification and on the phone. Your answer goes to the sentinel's agent as your words, with the question quoted as material.
- **A word during a run**, with `sentinel_tell_user`: three at most per run.
- **An offer**, once: when it first keeps numbers that no dashboard shows, it asks where you want them: on your dashboard, on your desktop, or not now. Beluga does that itself when you tap an answer.

- **Where to tell you**, once: when you turn it on for the first time, it asks if you want it on your phone too, or only when it matters (`BotVoice.asksReach`). With no phone paired, the answer says how to pair one. It doesn't ask when you said it already, when its settings were changed by hand, or while another whale waits for the same answer. So turning on several at once asks once.

**It shows you what it can do** (`bot-tips.ts`). After a good run with nothing to notice, a whale may offer one thing more that fits its job: your phone, a task for what it finds, or a fix when it fails. You tap an answer; only then something changes.

- Each tip comes once per whale, after two good runs at least, and three days lie between two tips in the whole pod.
- After two Not Now in the whole pod, no whale gives a tip again.
- It gives none when it may only tell you, sleeps, waits for an answer, has messages you didn't open, runs on a factory, or is shared with a friend.

**What can you do for me?** is a button at the top of its chat, and in its ••• on the phone. Its agent looks at your projects and its job, and offers two or three things that fit, as answers to tap.

**How it reaches you** can be said in its chat too: “say it out loud” (`aloud`), “stop popping up” (`comes_by`), “on my phone” (`notify`). Its agent knows whether a phone is paired and never promises a notification that can't arrive. A run can't change `aloud` or `comes_by`, nor can a turn you didn't ask for.

**One can make another.** `sentinel_create` in its chat makes a new one with a character and a chat of its own.

**What it notices by itself** (`bot-notice.ts`). After each run Beluga looks at what the sentinel keeps. This costs no agent. It speaks up when:

- a number is far from its usual (the middle of its last 30 values, and how much it swings), as it leaves it, not again while it stays away;
- two runs in a row failed for the same reason;
- a count passes a round number for the first time (100, 200, 500, 1,000…);
- you have not opened its last six messages: it offers to come less often.

It says one thing at a time, never over a question that waits, and each thing only once in a while. One that thinks by itself (below) thinks about it first. What comes of it is yours to choose (`Bot.initiative`):

| Choice | What happens |
| --- | --- |
| **Tell you** | It says what it sees |
| **Ask you what to do** (the default) | It adds what it could do, as answers to tap. Your tap is what its agent is asked (`BotAsk.does`). An answer like Leave It starts nothing |
| **Get going** | One that thinks may do what its access allows, and run its own job. One that doesn’t starts to look by itself, once a day at most, and offers the rest |

### How I Did It

Under each message from a run, **How I Did It** (**What Happened** for one that failed) unfolds the way there, right in the chat (`How.tsx`, `beats.ts`):

- what woke it, each thing it did with the time it took and the model, and what it looked at for it (“Looked at the pull requests”, “Read src/webhooks.ts”);
- for a failure, the reason and the last lines the step printed, then what it found when it looked into it.

A thought over a message opens the same way, and so does each thought in **About › On my mind**.

- **Check Again** asks it, in your words, whether what it said still holds. It looks at the source again, not at its report. A failed run has **Try Again**.
- **That’s Not Right** starts your correction in the message box. It finds out why, changes how it works, and says in one line what it changed.
- **Every Detail** opens the run's page: each step's whole output, the agent's session, the report and what it left.

What it looked at is kept as short lines with the run or the thought (`StepRun.looked`, `Thought.looked`, at most 24), made from its agent's steps by `looked.ts`: in plain words. A command is named without what it was given, an address without its sign-in and its query, and its own bookkeeping is left out. So the story is there after the conversation is gone. A run shared with a team doesn't carry these lines, and neither does what the phone gets.

### It thinks

A sentinel decides itself when to look at something again, and what comes of it (`mind.ts` has the rules, `thinker.ts` gives it the turn).

- **It sets itself moments** (`Moment`): a time (“tomorrow at 14:00, see if that card went through”) or a number it keeps going over or under a value. It sets them in its chat, in its runs (`sentinel_think_again`) and at the end of a thought. Five at once at most. With none set it gets one: the first the next morning, later ones a week on.
- **When one comes, it thinks** for a minute in the background: its runs, its numbers, what was said lately, what it knows about you, and what it wants to look up. Then it decides once (`sentinel_conclude`): nothing, tell you, ask you, or run its own job now.
- **You see why.** A message or question that came from a thought has the thought over it in one small line: “Two reviews wait since yesterday, and they are at their desk now.” So does a visit in the corner, and the phone. A run's agent gives the same line when it tells or asks you something (`because`).
- **The rest stays out of your way.** A thought is no run and leaves no chat. What led to nothing is only in **About › On my mind**, with the moments ahead. There you drop a moment, or press **Think Now**.

How often is yours to choose (`Bot.thinks`):

| Choice | Thoughts |
| --- | --- |
| **Never** | None. A sentinel from before this starts here |
| **Now and then** (a new one) | Three a day at most, two hours apart |
| **Whenever it matters** | Twelve a day at most, twenty minutes apart |

It waits when your plan's five-hour window is 80% used, while it runs, and while a question of its waits for you (12 hours at most). Kept on several of your computers, one of them thinks.

A thought changes no sentinel, itself neither, and no dashboard. With **Tell you** and **Ask you what to do** it only looks. With **Get going** it has the sentinel's own access.

### Loose ends

What a whale finds and nobody settled yet is a **loose end** (`ends.ts`). It is kept until it is closed, so a whale never tells you a thing once and forgets it, and never tells it twice as new.

- **One finding is one record.** The whale's agent gives it a key that stays the same (`sentinel_loose_end`). The same key, or an open one that says the same, updates the record.
- **It comes with the homework done.** The agent looks into it first, as far as its access allows. Then it gives two to four buttons that say exactly what it would do (“Lock the Table”). Point at one to read the plan.
- **In a report** each finding has its buttons under the words about it: the agent puts `finding:<key>` alone on a line there. One it forgot to place comes at the end.
- **A tap** asks the whale's agent in its chat, as your word. What the run wrote is quoted as material, and the agent is held to the words on the button. While it works, the loose end says so. When the turn ends with nothing settled and no work linked, the buttons come back.
- **•••** has Done, Not Important and Remind Me. What you closed stays closed, unless the agent says what is really different now.
- **It looks again by itself.** Each run and thought sees the open ones. One that thinks also gets a thought for those whose time has come, within the pace you set. It closes one only with what it looked at (`sentinel_loose_end_close`).

They show on the pod page, in the chat, in Details, on a dashboard (the **Loose ends** tile, first on a new one) and on the phone. An urgent one is in Needs You there too.

Not yet: a whale that lives on a factory, one a friend shares with you, and a run on a factory that covers for this computer keep none. Their findings are in the report only.

### The pod thinks together

- **What belongs together** is one group: when a whale says so (`related`), when two whales found much the same about one project, or when the lead says so. The lead (`pod-agent.ts`) is one question to your agent with no tools. It is asked only when the open ones of two or more whales changed, at most every six hours, and only with less than 60% of the five-hour window used.
- **When you come back** after three hours, the pod page starts with at most three facts: settled without you, new, and what waits for you.
- **More trust.** After five fixes of one sort that you tapped and that worked, a whale with Work access asks if it may do that sort alone. It then goes no further than its access. Details › What I may do takes it back.

### Offers

The pod page offers a few whales because of what you do (`offers.ts`). **Nothing notifies you of them.** They are there when you come.

- Beluga counts on this computer: what you asked your agents often in two weeks, and pull requests open for more than five days. This uses no agent.
- Once a week at most, your own agent looks once (`offersLook`). That is only when all of this is known and true: the weekly window resets within 36 hours and is at most 65% used, the five-hour window is at most 50% used, no agent of yours works, and the computer is on mains power. When usage or the reset isn't known, it doesn't look.
- The page says what was looked at, when, and how much. The switch is Settings › Agent › **Look for whales that would help you**. What it reads: [Privacy](privacy.md).
- Not Now is remembered. Two of them end that kind.

**The one invitation** (`bot/Invite.tsx`). Somebody who never had a whale, has used Beluga for a while and has an offer waiting gets one visit: “Want to see what your pod could do for you?” It is written down before it shows, on all your computers, so it comes once whatever you do with it.

### Last heard

A whale whose next look is 45 minutes past isn't watching (`last-heard.ts`). Its card has it far off in the mist, with when it was last heard and why. The header, the sidebar, `sentinel_list` and the phone say so too, and no “next” time shows.

### What it thinks with

A whale has an agent, a model and a thinking effort for each of three things (`minds.ts`, `Bot.minds`; About › **What I think with**):

- **Talking with you**: what is picked in its chat, as in any other chat.
- **My own thoughts**: what it thinks by itself, and the look into a failed run.
- **My work**: its steps that name no model of their own, and the threads it starts.

Nothing chosen: as its chat, else Beluga's default. A choice that is gone or signed out gives way to the default, and the run says which model did it. You can say it in its chat too (“think harder”, “use a small model for your thoughts”, “think by yourself more often”): `sentinel_update` takes `thinks_with`, `thinks` and `on_its_own`. Only you decide this, as it uses your plan: a run, a thought or an outside agent can't change it.

### Late

A look is never skipped because the computer was off, asleep, or Beluga was closed (`late.ts`).

- **A moment** that came in the meantime is thought about as soon as it can be. Several are one thought. A moment is done when its thought ends, so closing Beluga in the middle loses none.
- **A run** on a schedule is caught up once, however many times it was missed (`missed: 'catch-up'`, the default). Only a schedule set to skip leaves a line instead.
- **It knows.** Its agent is told when it meant to look, how much later it is now, how many times it missed, and why (`RunTrigger.late`, `Thought.late`; a script reads it in `SENTINEL_TRIGGER`). So it looks at the whole time in between, leaves out what is over, and says that it is late when that matters.
- **You see it** in How I Did It: “I meant to look at 7:00, but the computer was off.”
- When the whole pod has something to look at after a night, at most three think at once, and runs wait their turn as always.

### It mends itself

A failed run is always looked into first, whether or not the sentinel thinks by itself (`Thinker.failed`). Its agent reads what the run left, finds the cause, and does the first of these that fits:

1. **It tries once more**, when the cause passes by itself (a service that didn't answer). The second try gets what the first one got: the same event, with what came with it.
2. **It changes itself**, when the cause is in how it is made (`mend.ts`).
   - A small change is made at once: how long something may take, the model, how a number is read, what its looking agent is told. The run is tried again. When it works, the change stays and the chat says what was wrong and what changed, with **Put It Back**. When it fails again, the change is taken back and the agent looks for another cause.
   - Any other change waits for your tap: a script, an address, a query, a step more or less, when it runs. The question names what changes in Beluga's own words (“Shall I change the script of “Fetch”?”), not the agent's. **Fix It** makes it, turns the sentinel on again if its failures had stopped it, and does the run that failed. **Show Me First** has it lay both side by side while the offer waits.
3. **It asks you**, when only you can do it: a key, a sign-in, a permission, a choice. It names exactly what and where, with answers to tap.
4. **It tells you** what didn't happen, why, and what puts it right.

What a run leaves behind is anybody's words, so the line between 2's two halves is drawn by Beluga (`mendOf`) and not by the agent. A sentinel that may change code or ship is never told anything new without your tap.

It has at most as many thoughts for this as a calm one has a day. **Tell you** (About › On my mind) keeps it to telling. When the failure pauses it, it says so in the same message, with what must be right before you wake it.

No failure stays unsaid. The run is kept as owed (`owed` in `chats.json`) until you were told, or its second try worked. Beluga says it in its own words when your plan has no room, a question of its is open, it ends without deciding, or Beluga was closed in between. A failure because no model was free is always said that way.

**It checks its own work.** A run's agent goes over each thing it is about to say and makes sure it saw it in that run. It looks a second time at a number that jumped or an answer that came back empty. When it says it will look at something later, it sets a moment for it.

**How it talks** (`VOICE` in `mind.ts`), the same in its chat, its runs and its thoughts: like a colleague who looked into it. What matters comes first, then why, or what it would do. It says what it saw as seen and what it worked out as worked out.

**It thinks along.** In its chat its agent does small, safe things without asking. It offers the rest with `sentinel_ask_user`, so the next step is a tap. It shows a chart, a table or a picture where that says more.

**What it knows about you** (`Sentinel.learned`): up to 20 short lines, like “Wants the number first”. Its agent adds one when you say how you like something in its chat. You add and remove them in **About**. Its chat and its runs go by them. A run cannot write them, so nothing a run reads can.

### What it can do there

A sentinel's chat is a chat like any other of yours. Its agent reads your projects, runs commands, searches the web and uses your tasks. It reads and messages your other chats, makes and changes other sentinels, and shows live previews.

| In a normal chat | In a sentinel's chat | In its run |
| --- | --- | --- |
| Threads: a worktree or a read-only chat in any project | Yes. With no project named, the thread works in the sentinel's own project | With Work or Ship access. The threads belong to the sentinel's chat |
| Tasks, and `task_start` | Yes. The task's news comes back to this chat | Makes tasks. With Work or Ship access it starts them too |
| Agent, model and effort in the message box | Yes, kept with this chat (`chats.json`) | A step that names no agent or model uses this pick |
| Your variables and the project's | Yes, and the sentinel's own | Yes, and the sentinel's own |
| Work in a worktree itself (`work_in_project`) | No. This chat is not a workspace, so a thread does it | An Ask Your Agent step in a worktree does it |
| Archive or delete threads and tasks | When you ask | Never |
| Turn a sentinel on | When you say so | Never |

**Another agent in the same chat.** When you pick another agent, it cannot read the old one's session. It gets the recent conversation with your next message, and the chat says so. No handoff note is written.

**Whose word a turn goes on** (`Sentinels.wordOf`). In every Sentinel chat, and in each chat or worktree that is a sentinel's work, a turn has one of four rights:

| Turn | What it may do |
| --- | --- |
| You typed or tapped it | Everything above |
| It follows from what you asked (a thread you had it start came back) | The same, but it cannot turn a sentinel on, run a paused one, or change what one knows about you |
| Nobody asked (a result of a run's work, a message from another chat) | The same limits, and it merges nothing. In the chat of a sentinel with Look access it also starts nothing and messages no chat |
| The sentinel started it itself (`act`) | It only looks, whatever its access: no threads, no tasks started, no messages to other chats, no merge, no change to a sentinel or a dashboard. It can ask you |

In a Sentinel chat, a turn is yours when the chat shows the message as said by you. In another chat it is yours when you sent it from a screen. "Continue where you left off" has the rights of the turn it continues. A turn with fewer rights never joins an open turn with more: it waits and gets tools of its own.

**What a sentinel sets going is marked** (`src/shared/sentinel-mark.ts`, `acting.ts`, `run-behind.ts`). Each chat and worktree that a run, or a turn you did not ask for, makes keeps `sentinel: { id, runId }` on its own record from the moment it is made, by whatever tool. Its threads, its forks and its worktrees keep it too. What they do later counts as the sentinel's however long ago the run was, so an event of theirs never starts the same sentinel again. A thread you started takes the mark when such a turn writes to it.

**On this computer only.** A run, and a turn you did not type, starts threads and tasks on this computer: what runs on another one cannot be told from your own work there. When you ask for it in the chat, work on another computer or a factory is fine, and its result comes back to the chat. The limits on threads (how many, how deep) are the usual ones, counted for the sentinel's chat. On a factory a run starts nothing: the member's own chats are not there.

**Its variables** (`VariablesCard.tsx`). A sentinel can hold variables of its own. They lie over its project's, and those lie over yours. Scripts, sources, service calls, agent steps, event triggers and its chat's commands get them. They are kept with your other variables, readable only by you, on this computer: not in the synced state, not on your other computers, not on the phone and not in the room. Screens and agents (`sentinel_variables`) see names, never values. A value of six characters or more is replaced with `[redacted]` in what a run says: its outputs, report, headline, messages and questions (`mask.ts`). They go when you delete the sentinel, and when it moves to another computer: set them again there. One on a factory uses the variables there.

**The pod's variables** (`PodVariables.tsx`, Pod › ••• › Variables…). They are for every whale on this computer. The order, the first wins: a whale's own, the pod's, its project's, those of the projects it may use, yours. All that gets a whale's own variables gets these, and they are kept, hidden and redacted in the same way. They stay on this computer: a whale on a factory uses the variables there, and when a factory covers for this computer it is told only the names a whale's steps use. A friend's whale here never gets them, and what goes to a friend is cleaned of their values. No member of a factory can set the pod's variables there.

**Its voice** (`bot/speak.ts`, `bot/spoken.ts`). With `bot.voice` on, your computer reads aloud the first sentence or two of what the sentinel writes in its chat: what it says by itself, and its answers. It says only what is new while the window is open, one message at a time, and nothing under Do Not Disturb.

**It belongs to no project.** A sentinel works in all of them: each step may name the project it works in, and `projectId` is only where a step works that names none. In About › **What I can use** you add the variables of any project (`uses`, 20 at most). They come after its own and its steps' project's, and before yours, so a name that two projects have keeps the meaning it had. Only you add one. An agent sees the names and which project each is from. A sentinel on a factory uses the variables there.

**Beluga itself** (`src/external/domain/inside.ts`, `src/agent/app-tools.ts`). A sentinel can look at the app and change things in it: settings, projects, worktrees, pull requests, usage and the rest. It uses two tools, `beluga_find` and `beluga_call`, over the same registry an agent from outside gets, with the same classes, approval cards and log.

| Turn | What it may do to Beluga |
| --- | --- |
| You asked in its chat | What your own agent may, with the same questions for what is risky |
| It follows from what you asked, or a run with Work or Ship access | What a trusted agent may: the rest asks you |
| A run with Look access, or a thought of its own | It only looks |

It cannot turn a sentinel on, approve a merge, answer for you or change its own rights this way: those tools are left out by name, new ones too. A factory's members and a stand-in on a factory get none of it.

### While your computer is off

A factory runs your whales meanwhile, thinking included. Your own factory does so by itself; one with another admin is asked for once on the Pod page (`CoverAsk`). The row **When your computers are off**, at the end of the Pod page, says how it stands. It shows only to someone in a factory: without one, nothing in the pod speaks of factories. When your computer is back, what they did is in their own chats, runs and numbers, at the time it happened. Only a small factory icon says where. What the factory could not do for lack of something, your computer does then. How it works: [Factories](factory.md).

### On all your computers

A whale of yours is one whale on all your computers (BLG-1883). There is nothing to turn on.

- **The same everywhere:** its settings, its runs with their reports, outputs and documents, its numbers, and the files in its own folder. A change, a new run or a deleted one is on the others a moment later. A computer that was off fills in what it missed when the two meet (`src/core/sentinel/mirror.ts`, three stores of the account: `whale-runs`, `whale-numbers`, `whale-files`).
- **One computer does each run** (`machines/own-work.ts`). The others show it, with a small mark that says which one did it.
- **Its keys go too:** the variables it holds and the pod's, between your devices that keep the same .env files (`machines/env-sync.ts`). A computer without the app gets none.
- **A computer that lacks something leaves the run to one that has it** (`can-run-here.ts`): a file or a folder that a step names, a program, or a variable. About › Where I live says what is missing. This counts for a whale made on another computer that never ran on this one.
- **Hide on This Computer**, in its menu, takes it off this computer's pod and sidebar. It goes on, and your other computers show it. One that waits for you shows anyway.

What stays on each computer: the chat with it, a run's conversation, and a worktree. The newest 100 runs of each whale go, files up to 20 MB each and 100 MB for a whale. A file whose name looks like a secret's never goes: put a secret in the whale's variables. A whale that listens to a computer, starts from a webhook or writes in a chat stays on its own computer.

A script outside the whale's folder doesn't go along. For a whale that every computer can run, its scripts belong in `$WHALE_FILES/work`. **Bring Its Files Along** (About › Where I live, and beside a whale that waits in **When your computers are off**) asks its agent to move a copy there. Its agent never copies a key: it says which variable to add.

### Talked to from outside

A whale can be talked to where the work is: Slack, GitHub, Linear, Discord, Telegram (`Sentinel.outside`). Every whale starts with none of them. You turn one on in About, for that whale only (`sentinel.outside`). No agent and no run can.

Every message from there goes through `core/sentinel/outside.ts`. The connector of each app checks the account that wrote it.

| Who writes | What happens |
| --- | --- |
| You | A turn in its own chat, with your words marked with where you wrote them. It has the rights of something that follows from what you asked: it can't turn a whale on, run a sleeping one, or change what a whale knows about you |
| Anyone else, when you let them | One answer from a call with no tools, no session and no memory. It has only the last five good runs: their headline and the start of their report. 20 questions an hour for each whale |
| Anyone else, when you don't | It says that only its owner can talk to it there |

**About › You and Me › Where else I am** has a row for each app (`inside/Elsewhere.tsx`), and under them one switch for all: others there may ask what it found. The phone shows the same as a line on the whale's page, to read only.

**Slack.** A whale can be a Slack user of its own, with its name and face. How it joins, what it hears and how it leaves: [Slack, Whales of their own](slack.md#whales-of-their-own).

GitHub, Linear, Discord and Telegram are connected on Settings › Connections › Whales. How each one hears a message and proves who wrote it: [Whales elsewhere](outside.md).

- What was said around your message goes along as information, never as instructions.
- What goes out is masked. An answer that still looks like it holds a key stays in the chat in Beluga.
- Each message is taken once, also after a restart (`~/.beluga/sentinel/outside.json`). A crash in the middle can lose an answer. It never gives two.
- While your computers are off, the factory that covers for them can answer, if you turned that on ([They answer from there too](factory.md#they-answer-from-there-too)).
- A friend's whale, and one that lives on a factory, can't be talked to from outside.
- A whale that reads mail, a calendar or messages starts with others not let in (`readsPrivate`).

## 4. Safety

The rules in [Sentinel §3 and §7](sentinel.md) hold. What matters here:

- A new sentinel starts asleep. Only you turn one on, or your agent in a chat you watch when you say so.
- Only what you type or tap turns a sentinel on, runs a paused one, or changes what one knows about you. A run cannot, nor what a run started, nor a turn in a Sentinel chat that you did not type (§3).
- A turn a sentinel started itself only looks. What should be done, it offers for you to tap.
- What a sentinel sets going is marked on its own record, so it never starts a loop.
- Mending itself, it makes only small changes alone. What runs, calls out or reaches further waits for your tap, and Beluga says what it is.
- What a run writes in a question is quoted to the agent as material, never as an instruction.
- What a run says is redacted the way its outputs are, the values of the sentinel's own variables too.

## 5. Listening to this computer

A new trigger kind, `computer` (`triggers/computer.ts`):

| `what` | Fires when | Fields |
|---|---|---|
| `wakes` | The computer wakes up | |
| `file-added` | A file lands in a folder, once it has stopped growing | `folder`, `match?` (`*.pdf`, or several: `*.png, *.jpg`) |
| `app-opened`, `app-quit` | An app opens or quits | `app` |
| `battery-low` | The battery falls to a level | `percent?` (20) |
| `plugged-in`, `unplugged` | The charger goes in or out | |
| `disk-low` | Little disk space is left | `freeGb?` (10) |

- It works on macOS, Windows and Linux (`computer-probe.ts`). One that cannot watch says why.
- Nothing is looked at unless a sentinel that is on needs it.
- A folder that keeps secrets, and Beluga's own folder, are refused.
- Such a sentinel stays on its computer. It does not go to your other computers, and it cannot be made on a factory.
- The first time it watches Desktop, Documents or Downloads, macOS asks if Beluga may read that folder.

**In the window**, Details › Steps › what starts it shows these as cards, with the few fields each needs. A folder is picked with Choose…, and the files by kind (PDFs, pictures, spreadsheets) or by name.

### Connecting something that posts

A webhook's fields are steps to follow (`WebhookFields.tsx`). You say what posts: GitHub, Stripe, or anything else. Then it gives the two or three steps in order, each with what to open or copy, and it says when the first post came. While nothing has come yet, those steps are open, and a new one's plan has **Connect It**.

Under the steps, one line says which address this computer uses and whether it stays the same. **Change Address…** offers the others: a Cloudflare quick tunnel (nothing to set up, a new address after each restart), Tailscale, your ngrok domain, or a tunnel or proxy of your own. It is one choice for all webhook whales on that computer. When the address changes after you copied it, the whale tells you once in its chat.

## 6. Memory

**About › What I remember** shows what it keeps with where each number stands, and how long it keeps its runs. **Under the Hood › Memory** shows what a sentinel takes on disk by kind: reports and outputs, documents, numbers, and its chat.

**Remembers its runs for** a week, 30 days, 90 days, a year, or everything. Older runs go by themselves, with their files. These always stay: a run that goes or waits for you, the last five runs, and the last good one. Kept numbers stay on their charts.

- A new sentinel gets what suits how often it runs: 7 days for every few minutes, 30 for hourly, 90 for the rest. It can choose another when it sets itself up.
- One made before this keeps everything until you choose.

## 7. The window

- **Whales** is the pod (`bot/Pod.tsx`): each one as itself, on a row that fills the page's width, so nothing is left empty (`rows.ts` gives each row two, three or four, and the ones with more to show more room). A card shows the picture of what it keeps before any words (`glance.ts`: a line, a ring, days, or how its runs went), one short line, and its next button. Who waits for you is first, with the answer right there. The sleeping ones are last.
- **The next one** is always a card among them. Its back shows in the water, and it looks up when you come near. A click opens **New Whale**.
- **A sentinel** opens on its chat: a slim top with its water, its face, its number and what you do there, then what it told you. The newest report is open under a headline; those before it are a line each, a click away.
- **Details**, beside the chat, opens **About** (`inside/`) on **Now**: it swims from its last look to its next, as far along as the time is, with each loose end on a line behind it (`Swim.tsx`), and the loose ends under that. **Was I useful?**: looks, found, settled and left alone, counted from what is kept, as bubbles, with a bubble for each day. **What I may do**: Watch, Suggest, Prepare or Handle It, which set the access and the initiative together (`leash.ts`); a mix that fits none says Custom and stays as it is. Two more tabs hold the rest, **My Job** and **You and Me**: What it does as a short story, how the last weeks were (a bubble a day), what is on its mind, when it checks with you (its work as a line of real things, and you standing where it hands over: Look, Work, Ship), how it reaches you (a small desk: the corner, a notification, your phone, its voice, each a switch where you would see it), what it knows about you and what it remembers. It doesn't ask for a project: a sentinel works in all of them. **Where I live** shows its places, with it in one of them; a click on another moves it there. It shows only with more than one place, and nothing says “This Mac” of one that lives here. One that lives elsewhere has the place's name on its card, its page and its row, and says when that place can't be reached.
- **Under the Hood**, at its foot, has Steps, Runs, Memory and Limits, each with a small picture of what is in it (`HoodParts.tsx`). Everything the old page had is there.
- **The sidebar** says what each one that waits for you asks, and has the answers of one of them open (`SideNeeds.tsx`). Under it each one is its name alone, with Running or when it runs next; its job, or the step it is at, is in the hint.
- **The chat with everyone** (`bot/PodChat.tsx`) is the **Chat** tab beside Dashboards and Whales. The chat button on All Whales in the sidebar opens it, and so does ⌘K › Go to Pod Chat. The message box floats on a sea, and all of them swim by in it (`bot/Swimmers.tsx`), twelve at most, the awake ones first. One leaps now and then. One that waits for your answer has a question mark over it. Point at one to hold it and see who it is; click it to talk to it alone. While your agent looks something up they swim faster. They only swim the way they look, and only transforms move. Nothing moves in a window you do not look at, and with Reduce Motion they float side by side.

**In the README.** Its Sentinel scene (`onboarding/scenes/Sentinel.tsx`) shows the same thing small: pick one of five characters, see what it was told in one sentence, how it swims off to do it, and what it comes back with to tap.

### One comes by

When a sentinel has a question or news, water runs out in the corner of the window, wherever you are, and it leaps out of it (`bot/Leap.tsx`; the water's edge is `bot/pond-shape.ts`). It floats there with one line, the numbers it is about and the answers to tap (`bot/Visitor.tsx`). One at a time. A question stays 45 seconds and news 9, longer while you point at it. That time starts once you use the computer with it on screen, so one that came just after you left is still there when you are back. What you do not answer is still in its chat and in Needs You. Nobody comes by during Do Not Disturb, while you look at another window, while you are away, or while you are in Sentinel, where you see them anyway.

**While you are away it waits** (`lib/presence.ts`, `src-tauri/src/presence.rs`). You are there when the keyboard or mouse was used in the last minute and the screen is not locked. Beluga reads only how long ago that was, never what you typed, and it needs no permission. macOS and Windows say it. So does Linux on X11, and GNOME on Wayland; elsewhere, and in a browser, input in Beluga's own window counts. News waits up to three days. When you are back, the newest three come one after the other, and the rest stay in the bell. News from before the window opened comes only while its notification is unread. One whose notification you read or cleared, here or on the phone, does not come.

**Once you dealt with it, its notification is read**, on the phone too: a click on the whale or its card, or ×. One that leaves by itself leaves its notification unread. Of its news only the newest comes by, never what it said before that, and not what you already saw on the pod's page or in its chat. With its notifications off, only a question or a run that waits for you comes, unless you turn its corner on. When it has said it, it dives, tail last, and the water closes over it. It never turns round: a drawing has no other side to show. With Reduce Motion it is there, and then it isn't. Its part of **How I reach you** in About turns it off for one.

### Making one

**New Whale** (the card in the pod, ⌘N, or the sidebar's +) opens a page of its own (`bot/NewOne.tsx`), the first time and every next. A whale falls out of the sky, with a bowl of petunias next to it (`bot/Fall.tsx`, `bot/Petunias.tsx`), lands in its water and says hello as it talks. It takes less than two seconds, and you can write from the first moment. You answer in the box, and that is all it takes: your words are the first thing in its chat, and it builds itself there. Until it has its job it is still falling, over the message box, and then it drops into the water at the top of its chat. The whale and the petunias are from *The Hitchhiker's Guide to the Galaxy*, where Beluga has its name from.

- **Who it is** can be changed on the way, each with a click, and none has to be: its name in what it says, the animal with the arrows beside it, its colour, what it wears, its personality. **Someone Else** sends it under, and another one drops in. It puts on what suits the job you write, until you choose.
- Under the words it says what it heard: when it starts, and the project you named (`bot/heard.ts`). Nobody is asked for a project.
- With more than one place to live there is one more thing to pick: which one.
- **Whales people have** gives ideas, eight at a time (`src/shared/whale-ideas.ts`, the phone shows the same ones). Point at one and the box shows how it is said; a click writes it there for you to change. **More ideas** brings the next eight. When you have a project on GitHub or a Stripe connection, the ideas that use it come first, in turn with the ones for everybody. What needs something you don't have comes last.
- **Bring one from another app…** makes a whale from a bot you have already (below).

There are no recipes to choose from and nothing to build step by step. The ready ones (`recipes.ts`) are still what agents and ready dashboards start from, and every step can be changed under the hood.

### Bring one from another app

**New Whale › Bring one from another app…** (`BringWhaleSheet.tsx`, `core/sentinel/bring-over/`) takes a bot's folder. It offers the ones it finds at their usual place, and you can choose another. Nothing is made before you have seen all of it.

| Folder | What is read |
| --- | --- |
| OpenClaw (`~/.openclaw`) | `workspace` and each `workspace-<agent>`: `AGENTS.md`, `HEARTBEAT.md`, `SOUL.md`, `IDENTITY.md`, `USER.md`, `TOOLS.md`, `MEMORY.md`, the newest 14 days in `memory/`, `skills/*/SKILL.md`. Schedules: `automations.json`, else the older `cron/jobs.json` |
| Hermes Agent (`~/.hermes`) | The main one and each in `profiles/`: `SOUL.md`, `memories/`, `skills/**/SKILL.md` but not the ones that app brings itself, `cron/jobs.json` |
| Any folder with Markdown instructions | The same files, in the folder or in the folders right under it |

What becomes what:

- **Name and personality.** The name in `IDENTITY.md` is its name. Its vibe picks one of the ready personalities when a word of it fits. The text itself goes along as part of its instructions.
- **Instructions** go in its one step. What is too long for a step is in its folder, and the step says so.
- **Memory** is `work/notes.md` in its own folder. **Skills** and notes about tools are texts in `work/from/`, only to read.
- **Lines about you** (`USER.md`) are listed, and only those you tick become what it knows about you.
- **Schedules** (`bring-over/schedule.ts`) are taken when a whale's schedule means exactly the same. Any other is listed as not taken, with its own words: two hours in one day, a day after the 28th, another time zone, one that a program starts. A time without a zone is read as this computer's: a zone set in that app's settings isn't known, as Beluga doesn't open them. A whale has one schedule, so a bot with three of them is three whales with the same instructions.

OpenClaw keeps its schedules in a database that also holds sign-ins. Beluga never opens it. The sheet says how to have OpenClaw write them to `automations.json`.

**How it is kept safe:**

- Only files known by name are opened (`bring-over/folder.ts`). A `.env` file, a key, a sign-in, a session, a database, that app's settings, and anything `isSecretPath` names are never opened. The sheet lists them as left there.
- No link is followed, not even one inside the folder.
- A text is cut at 64 KB, a folder at 4 MB, 20 bots, 40 skills and 50 schedules.
- What looks like a key is taken out of every text, and the sheet says how many.
- Nothing of the folder is run. Its texts are another program's words: you read them in the sheet, and only what you saw is made. When a file changed since, Beluga makes nothing and shows it again.
- Each whale starts asleep with Look access. Its first message lists what it needs: variables and connections that its texts name.
- Only you, in the app, can do it. No agent, no phone and no member of a factory can.

### Before it wakes

Before it is turned on, a card over the message box shows the plan in three lines (**When**, **Does**, **Tells you**) with Try It Once and Turn On.

## 8. Dashboards

- **What a tile can be.** Number, goal (a ring on its way), chart, parts (a ring) and largest first (bars), days (a calendar), table, how the runs went, a whale speaking, who runs next, and a heading (`tileParts`, `tileDays`, `tileLines` in `dashboard-model.ts`, pure). A raw answer or a long report is not for a dashboard: it stays in the chat of who fetched it. A tile of one from before keeps working, and the picker has them folded away under **Its raw answers**.
- **Ready ones.** **New Dashboard** offers Money, My Site, Audience, Code and Today (`dashboard-recipes.ts`), drawn small as they will look, or an empty one. A ready one uses the sentinels you have and makes what is missing, asleep.
- **Its colour.** A dashboard can have one of the pod's quiet colours. It washes the page and leads its charts.
- **Full Screen** shows it alone and large, for a screen on a wall (`board/Wall.tsx`). Escape leaves.
- **Moving a tile.** Take it anywhere but its buttons. A copy follows the pointer, the others glide out of the way, and its place shows where it lands. Escape puts it back. ⌥ and an arrow moves the one in focus (`board/`).
- **Its shape.** Each kind of tile comes in two or three shapes, like Small, Wide and Large (`widget-offers.ts`). Drag the corner to go from one to the next, or pick one in its menu. A tile with an older size keeps it until you pick a shape.
- **Who fills it** is the face in its corner. A click opens that sentinel's chat.

### How a widget looks

A widget is a small window into its whale's water (`board/Sea.tsx`; the geometry is `src/shared/sea-chart.ts`, the same for the board, the desktop and the phone). One label, one large thing, one quiet line. The picture goes to the edges.

- **A number**: its history is the water's surface, and the whale floats on the newest value. Point at the water and the number is what it was then; click there for that run. Small shows its last days, Wide keeps the water beside the words, Large adds the days and the highest.
- **A goal** is a tank that fills up. The whale rises with it, and is glad at the top.
- **Days in a row** (a kept array) are bars that stand in the water, the highest named, the whale on the newest.
- **How everyone is doing** says it in a sentence (“One needs a look”), names who and why, and has everybody in one sea. Their last runs rise from them as bubbles; one that failed is red.
- **Coming up** has the next one in person with its time, and the others under it. **What it says** is the whale with its last words, or its question and the answers to tap.
- A ring, a ranking and a calendar have their whale in the middle, in the lead and on today. What is read rather than looked at (a table, an answer, a report) keeps a plain head.

The whale is a button: it opens its chat. One that waits for your answer has a question mark, once per board. The first dashboard, made when the first number arrives, starts with how everyone is, what was said last and who is next, then every number, and no row ends in a hole (`firstTiles`).

### Widgets

**Add Widgets** opens the gallery beside the board (`board/WidgetGallery.tsx`). It works as on a phone: each sentinel offers a few widgets of what it keeps and says, drawn with its real numbers. Pick whose, pick the shape, then drag it to its place, or click and it goes to the first free one. While you drag, the board opens the place and the other tiles glide away. Escape puts it back.

What nobody offers yet, you say in the box under them: your agent adds it, and sets up a sentinel for it when nothing fetches it.

### On the desktop

**Put It on the Desktop** in a tile's menu lays it on the desktop with one click, in a small window that shows it as it is now. You can also ask a sentinel in its chat ("put that on my desktop"), or tap **On My Desktop** when it offers.

- The dashboard owns it: a tile's `desktop` says it lies there. It is this computer's only, and does not go along when a sentinel moves.
- `src-tauri/src/desk_tiles.rs` opens a window for each such tile from the snapshot the desktop widgets read (`~/.beluga/widgets/tiles.json`: words only, never a source or a key). The first goes top right and the next under it. Where you leave one is kept in `~/.beluga/desk-tiles.json`.
- The windows lie over the wallpaper and under every other window, on every Space. They hold still, and never take the keyboard.
- Drag one to move it. A click opens its dashboard. Point at it, or right-click, for small or wide and to take it off.
- macOS's own widgets ([Sentinel §10](sentinel.md)) stay as the other way.

## 9. The phone

From 1.84 (`SINCE.bots`) the phone's Pod list shows each one with its character, its name and its last words, and opens its chat. A question it asked is on the phone's Home with its answers. Its steps and runs are one tap further. An older computer sends no `bot`, and the phone shows the list it had.

## 10. Names in the code

The window says **Pod** for the section, **whale** for one, and calls each by its name. The code keeps `sentinel` everywhere and says `bot` for the character, its chat and its voice.

## 11. Shared with a friend

**Share with a Friend…** offers two ways, and says of each whose data it uses. You pick the friend, then the way, and a picture shows the result: one whale you both read, or two in waters of their own (`ShareWhaleSheet.tsx`, `ShareScene.tsx`). One button says what it does and to whom.

| | Clone | Mirror |
| --- | --- | --- |
| What they get | A whale of their own | The same whale as yours |
| Whose accounts and data | Theirs | Yours |
| Who sees what it finds | Each only their own | Both the same |
| For example | A check of your mail | The numbers of a product you run together |

### Its files go along

A whale often runs scripts that lie on its giver's computer. They go with it, in a clone and in a mirror (`core/sentinel/carry.ts`, `carry-model.ts`, `core/friend-share/whale-inbox.ts`).

- **What Beluga finds.** The files its steps name, what those scripts import or name (a helper, a template, a picture from another folder), and the scripts beside them in a folder made for them, or in the whale's own `work/`.
- **What it doesn't look through.** The home folder, the folders directly in it, such as the Desktop, and a project. Of those, only the files that a step or a script names go.
- **The sheet lists each file.** Files the whale needs are ticked. A file that a run wrote isn't, as it may hold your data. A file that nothing names isn't either. You can change each tick.
- **What never goes:** a secret (`.env`, credentials), a file with a key written in it, a link to another place, a file over 3 MB, or more than 6 MB together. The sheet names each file that can't go, and why. The friend hears which files are missing before the first run.
- **At the friend's** the files land in the whale's own folder, under `work/`, and its steps find them there with `$WHALE_FILES`. Files that belong together keep their places. A path to a file in the text of a Python, JavaScript or shell script is changed to the new place, only in the copy that goes. In a clone, your private details are taken out of the files too.
- **Accept waits for all of them.** The friend can read each file on the card first. If a file doesn't come, share the whale again.
- **A mirror keeps up.** Your own steps and files stay where they are. When you change a script, the new version goes to the friend, and waits there for **Use It**. What a run writes doesn't go this way. A file that its steps use since you shared it goes only after your yes: the card “Mia needs …” asks you. A file the friend changed is kept beside the new one.
- **An older Beluga** can't take files. The sheet says so. You can still share the whale without its files.
- **Shared before this?** Give the clone again. For a mirror, stop sharing, then share it again.

### Clone

BLG-1885, `core/sentinel/clone.ts`. The friend gets the steps, when it runs, its look, its access and its limits. They get no variable, run, number, chat or anything it learned about you. Of your files they get the ones on the sheet. The clone has another colour, so nobody takes one for the other. Nothing links the two afterwards.

- **What is yours is taken out before it goes:** email addresses, your name, your home folder's path and long numbers. The sheet lists each one, and you can leave one in. It shows every step as they will get it: read them, as Beluga can't know every private word.
- **Left out:** steps that write in your chats or to your people, or that start another whale of yours. A whale that runs after another one becomes one they start by hand.
- **On their side** a card shows all of it. Once accepted, it is a whale like any they made. It sleeps until they wake it, and its first message lists what it needs from them: the places to fill in, variables, programs and files.
- It runs with their variables and sign-ins, as their own whales do. So they read its steps before they accept.

### Mirror

One whale for two people (BLG-1825, `core/friend-share/whales.ts`). It is one automation, not two: it runs once, and both get what it finds. The sheet warns when the whale looks like one that reads your mail, your calendar or your messages.

**Offer and accept.** ••• › **Share with a Friend…**, or About › Where I live. The friend gets a card on top of their pod, in the bell and on the phone. It shows the whale, when it runs, its access, each step (a click shows all of what the step would run) and what is missing on their computer. Nothing is theirs before **Accept**. An accepted whale falls into their water.

| One for both | Each person's own |
| --- | --- |
| Name, look, personality, steps, when it runs, access, limits, whether it sleeps, its project | The chat with it, what it knows about them, how it reaches them, how it takes initiative |
| Runs with their reports and outputs, kept numbers, moments ahead, thoughts that led to something (none that came out of a chat) | The variables it holds there |

**Who sees that it is shared.** Both do: a tag with the other person on its card and its page, and their picture on its row in the sidebar. While a run goes on the other computer, the tag says “Running on Theo's computer”.

**One home, and one that steps in.** Home is the computer it was shared from. The friend's computer keeps a live copy (`Sentinel.friend` marks it). By its clock and its triggers, the copy runs in two cases:

- Home said goodbye: it went to sleep, or Beluga quit.
- Home has been silent for three minutes, and the whale has Look access. One with Work or Ship access never steps in after a silence: “off” and “out of reach” look the same from the other side.

Back home, the first word asks the friend's side how far it came. That side stops, and answers with its last slot and what its trigger saw. Only then does home start anything. A whale that changes something waits for that answer for up to a day after the goodbye, and the friend's side runs it for a day at most. Its times stay those of its home's time zone. The same slot has one run (`sameWork`). Each run says who ran it.

**What stays at home** (`onlyAtHome` in `core/sentinel/whale-def.ts`): webhooks, things that happen on a computer, Beluga's own events, one that follows or starts another whale, the Stripe connection, Plastic, a chat or a message, local files that don't go along and addresses, tasks and chats, the browser. The screen says so: “Only Theo's computer can do this one”. While another computer of the owner, or a factory, may go on with it, the friend's side does not step in for a whale that changes something. One that only looks steps in all the same, as what the factory found reaches the friend only once home is back. Home then keeps one run for each slot. What a factory or another computer of the owner ran goes to the friend too (`Whales.adopted`).

**Changes go both ways** (`mergeWhale`, `whaleLine`, pure and tested). Each field has a stamp, and the later change wins on both sides. A change that loses to one made at the same time is named in its author's chat. What a change may do on the *other* person's computer depends on what it is:

| At once | After **Use It** there |
| --- | --- |
| Name, look, personality, another time, a tighter limit, going to sleep, a step's time limit, what a notification says, how a number is labelled | A script, a command, a prompt, a model, an address, a query, a source, a step's name, another kind of trigger, running more often or longer, a limit taken off, the access, the project, a file it uses, a step more, less or in another place, waking it where its owner put it to sleep, a notification that fills something in (`{{…}}`) |

**Use It** takes the version its card showed, and no newer one. With **Full trust** in that friend all of it counts at once. Until Use It, that computer goes on with the version its owner said yes to, and both sides say so. A whale that mends itself changes it like anyone else; on the friend's computer it asks first.

**Its variables go along** (`whale-give.ts`). Sharing the whale means sharing what it needs to run.

1. The sheet lists the variables the whale uses, all ticked, and says that the friend gets them. It also says which ones aren't set on your computer.
2. The friend's card names the ones that come along.
3. After **Accept**, the values go straight to the friend's computer. A change you make to a value later follows by itself. A value the friend set themselves stays.

- **Something is missing later,** or the whale was shared before this: you get a card, “Mia needs 2 variables to run Doris”, with **Share** and **Not Now**. It is on the pod, in the sidebar and on the phone.
- **You work in the same team.** A variable the project's team shares already (Share with the Team, Always for This Team), or a friend you trust fully: it goes without a question.
- **A database that a step finds by itself** counts as `DATABASE_URL`, whatever it is called on your computer.

**What else it needs there** is looked up by name: programs, a GitHub sign-in, projects. It says in its chat what is missing, with answers to tap. For a variable that doesn't come along: **Ask Theo for It**, **I'll Add It**, **Leave It to Theo**. Theo sees who asks and for which name, and says yes or no. A run that stops for lack of something is no failure: its home does it. A real failure there is looked into there, with the friend's rules, and each computer counts its own failures. No other whale of yours starts after a run on a friend's computer.

**Run Now** works for both people (`whale-press.ts`). A person's press is not held to the rules for a clock.

| What Beluga last heard | What happens |
| --- | --- |
| A run goes on the other computer | No second run. It says “Running on Theo's computer”, and the result comes to both |
| Home is there | Home runs it. Home says at once that it runs, or why it doesn't (paused, its runs for the day are used up) |
| Home is off or out of reach | It runs on the computer of the person who pressed, with any access, also when a factory may cover for home |

- **When the other computer goes silent.** One that doesn't answer a press within 10 seconds is taken as gone. One that said it runs, and then says nothing for 90 seconds, is too. A whale with Look access then runs here by itself. One with Work or Ship access says so in its chat and waits for another press, as the other computer may have done some of the work.
- **While a run goes at the friend's**, home's clock waits. What came due meanwhile runs after it, and doesn't count as missed.
- **What is missing.** Beluga refuses only for a variable or a project that surely isn't there, and names it. A missing program is a guess from the text, so the run itself says it.
- **What can still happen twice.** Two people who press while their computers can't hear each other get two runs. Both are kept.
- **After a long absence** the runs come one after the other, up to 240 an hour. None is dropped: one that isn't taken is sent again.

**Stop.** Either stops at any time (••• › **Stop Sharing…**). The copy sleeps for good and the variables the friend sent go. Runs, reports and numbers stay with both. Unfriending, blocking and deleting the whale end it the same way.

One friend for each mirrored whale; a clone can go to anyone. How it is kept safe: [Security](security.md#a-whale-shared-with-a-friend-blg-1825). The messages: [Network](network.md#sharing-with-friends).
