# Whales elsewhere: GitHub, Linear, Discord, Telegram (BLG-1926)

You can talk to a whale where the work is, and it answers there. What a message may do is one rule for every app: [Talked to from outside](sentinel-bots.md#talked-to-from-outside). This page is about the connectors in `src/core/outside/`: how they hear a message, how they prove who wrote it, and how they answer. Slack has its own bot ([Slack](slack.md)).

Beluga has no server. Every connection starts on one of your computers, or on the factory that covers for them ([They answer from there too](factory.md#they-answer-from-there-too)), if you turned that on. A connector runs only while you connected its app **and** at least one whale is let there (About › You and Me › Where else I am). On GitHub, you also pick at least one repository.

## How each app works

| | GitHub | Linear | Discord | Telegram |
| --- | --- | --- | --- | --- |
| You connect with | The sign-in that `gh` has | A personal API key (or the tasks board's) | The token of a bot you make | The token of a bot you make with BotFather |
| You write | `/whale Pearl …` at the start of a line | `/whale Pearl …` | `@Bot Pearl …`, a reply to the bot, or a direct message | A direct message; in a group `/whale@bot Pearl …`, `@bot Pearl …`, or a reply |
| It hears by | Two reads a minute for each repository: comments on issues and pull requests, and comments on lines | One read a minute | The Gateway (WebSocket) | `getUpdates`, held open for 50 seconds |
| You are | The user id of the `gh` sign-in | The user id of the key | The account that sent your code | The account that sent your code |
| Others who count | `OWNER`, `MEMBER`, `COLLABORATOR` | Active members, no guests | People on a server you wrote to the bot on | People in a group you wrote to the bot in |
| It answers | From your account, in the same thread | From your account, in the same thread | As a reply from the bot | As a reply from the bot |
| Older messages | Up to a day | Up to a day | Only what a short break in the connection missed | Up to 30 minutes |

There is no `@` before a whale's name on GitHub and Linear, because `@name` calls the real person who has that name.

## Which whale

The name comes first in the message: all of it, or one word of it ("pearl"). With no name, the message goes to the whale talked to last in that conversation, else to the only whale that is let there. When neither is clear, Beluga lists the whales that can be talked to.

## Who wrote it

- Only the app's own user id counts. A name, or what the text says, never does.
- Bots, webhooks, and apps that act for a person are never answered.
- On GitHub, someone who looks after a repository can edit your comment. Beluga asks GitHub who edited a comment last, and drops it when that is not its writer.
- An agent that uses your `gh` sign-in or your Linear key writes as you. A `/whale` comment from it counts as yours. That is one more reason why words from outside have fewer rights than words in the chat.
- On Telegram and Discord, a message passed on from somebody else is dropped.
- Anyone can find a bot. So a stranger's direct message gets no answer, and neither does a group you never wrote in.
- The code that links your account has ten characters. It works once, for ten minutes, and eight wrong tries end it.

## Never to itself

An answer on GitHub and Linear is posted from your account, so it would count as yours. Its first line says which whale wrote it. It also carries a mark: a hidden comment on GitHub, and the comment's own id on Linear. Every Beluga drops a comment with that mark, or with that first line, also a teammate's. `isWhalePost(text, id)` in `src/shared/outside.ts` is the one place that knows both, for anything else that reads comments.

## What goes out

- An answer calls nobody. Each `@` gets a gap that you don't see, and Discord is told to allow no mentions.
- A public repository asks you once, in words, before a whale can answer there. Beluga checks again before each post: a repository that became public gets nothing until you say yes.
- Long answers are cut to what the app takes (2,000 characters on Discord, 4,096 on Telegram) and go out in pieces.
- A `429` waits as long as the app says. A post is never sent twice after a broken connection, because the first one may have arrived.
- Others get at most 30 posts an hour in one conversation.

## What is kept

`~/.beluga/outside.json` (0600) holds the tokens, who you are in each app, the repositories, how far each was read, the last messages taken, and which whale was talked to last. A token goes in once. It never enters the state, a log, an error, the phone, or a friend's or teammate's Beluga.

**Connect once.** Your other computers get the connections over your own encrypted channel (`outside.keys`), so whales answer while any of them is on. For each app the newest change counts, and a disconnect is a change too, so an app doesn't come back from a computer that was off. How far each app was read, the messages taken, and the whale talked to last go along: the next computer goes on where the last one was.

- GitHub also needs `gh` on that computer, signed in as the same user. A computer where it isn't leaves the repositories to another one, and says so when there is none.
- A repository is known by its host, owner and name. It doesn't need a project on each computer.

Your computers tell each other what they listen to (`outside.here`), and the first by address goes on. The others stand by. When they are not linked, Telegram itself lets only one read (409). On GitHub, a comment that already has a whale's answer gets no second one.
