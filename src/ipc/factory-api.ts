import { UpdateStep } from '../shared/factory-update.js';
import { z } from 'zod';
import { Access, FactoryAgent, FactoryId, FactoryTool, ItemRef, PeerId, QueueLimits, Role, RunnerAdd, SignInTarget, RunsWith, TaskReport, Upkeep } from '../shared/factory.js';
import { FactoryChatChannel, FactoryChatRead, FactoryChatSend, FactoryChatsFind, FactoryChatsSearch, MAX_WAIT_THERE_MS } from '../shared/factory-chats.js';
import { SlackMine } from '../core/slack/protocol.js';
import { Sorting } from '../shared/sorting.js';

/**
 * Factories (BLG-1521, src/shared/factory.ts): one always-on computer a team works on together.
 * Every method the factory plan needs is declared here up front, so later work never edits the
 * coverage files again. Until a method is built, its handler answers in plain words that it isn't
 * ready; the demo answers for real. Browser-safe: zod only.
 */

const fid = FactoryId;
const name = z.string().trim().min(1).max(80);
const queueId = z.string().min(1).max(64);
const wsId = z.string().regex(/^wt-[0-9a-f-]{12}$/);
/** What a command runs on a copy of: a worktree, or a chat with none (its own files). */
const runFrom = z.string().regex(/^(?:wt-[0-9a-f-]{12}|chat-[0-9a-f]{8})$/);
const taskKey = z.string().regex(/^[A-Z][A-Z0-9]{0,9}-\d{1,7}$/);
const sentinelId = z.string().min(1).max(64);
/** A Slack mention handed over: Slack ids only, never its text (the factory reads it from Slack). */
const SlackMention = z
  .object({
    team: z.string().regex(/^T[A-Z0-9]{2,30}$/),
    channel: z.string().regex(/^[A-Z0-9]{2,30}$/),
    ts: z.string().regex(/^\d{1,12}\.\d{1,8}$/),
    // The thread's first message (none: the mention starts one).
    thread: z.string().regex(/^\d{1,12}\.\d{1,8}$/).optional(),
    user: z.string().regex(/^[UW][A-Z0-9]{2,30}$/),
  })
  .strict();

export const FACTORY_API = {
  // ---- the factories you're in
  // → FactoryView[] (empty: in none, and the app shows nothing new).
  'factory.list': { args: z.tuple([]) },
  // Join with a link (beluga://factory#…) or its 12-character code: → { ok: true, factory } or { ok: false, error }.
  'factory.join': { args: z.tuple([z.string().trim().min(12).max(400)]) },
  'factory.leave': { args: z.tuple([fid]) },
  // A new invite (admins): → Invite { link, code, expires }.
  'factory.invite': { args: z.tuple([fid]) },
  'factory.requests.approve': { args: z.tuple([fid, PeerId]) },
  'factory.requests.decline': { args: z.tuple([fid, PeerId]) },
  'factory.members.setRole': { args: z.tuple([fid, PeerId, Role]) },
  'factory.members.remove': { args: z.tuple([fid, PeerId]) },
  'factory.rename': { args: z.tuple([fid, name]) },
  'factory.setIcon': { args: z.tuple([fid, z.string().trim().min(1).max(40)]) },
  // Update Beluga on the factory (admins, BLG-1651), one step at a time: the latest release, or a server
  // file from this Mac sent in pieces; `status` says how it stands (shared/factory-update.ts). No step: the latest release.
  'factory.update': { args: z.tuple([fid, UpdateStep.optional()]) },
  // Repair a factory that stopped answering, over your own ssh. Nothing to run: → { host } to offer. With a host: runs it in a
  // terminal here (you type any password into it) → { host, key }, the terminal's key.
  'factory.repair': { args: z.tuple([fid, z.object({ host: z.string().trim().max(255).regex(/^[A-Za-z0-9_][A-Za-z0-9._-]*(@[A-Za-z0-9][A-Za-z0-9._-]*)?$/), size: z.object({ cols: z.number().int().min(1).max(1000), rows: z.number().int().min(1).max(500) }).optional() }).strict().optional()]) },

  // A factory that can't be reached: turn Tailscale on here when that's why, and link again now. → { login? }, a page to open to log in.
  'factory.connect': { args: z.tuple([fid]) },

  // ---- who may see and work on an item
  // Open, Claimed or Private, and whom its owner lets in.
  'factory.access.set': { args: z.tuple([fid, ItemRef, Access, z.array(PeerId).max(100).optional()]) },
  // Ask the owner of a claimed or private item to let you in.
  'factory.knock': { args: z.tuple([fid, ItemRef]) },
  // The owner answers a knock: let them in (true) or not.
  'factory.knock.answer': { args: z.tuple([fid, ItemRef, PeerId, z.boolean()]) },
  'factory.claim': { args: z.tuple([fid, ItemRef]) },
  'factory.release': { args: z.tuple([fid, ItemRef]) },

  // ---- what work runs with there
  // A sign-in on the factory: start it (→ a link to open), paste the code it gives, or remove it.
  // Its target says whose account: 'mine' (the default) or 'factory' (admins: start answers
  // { confirm } first, and goes on only when called again with that confirm from the admin's app).
  'factory.signIn.start': { args: z.tuple([fid, FactoryAgent, SignInTarget.optional(), z.string().regex(/^[0-9a-f]{32}$/).optional()]) },
  'factory.signIn.paste': { args: z.tuple([fid, FactoryAgent, z.string().trim().min(1).max(2000), SignInTarget.optional()]) },
  'factory.signIn.remove': { args: z.tuple([fid, FactoryAgent, SignInTarget.optional()]) },
  // Your own GitHub sign-in on the factory (gh's device sign-in: → { url, code }), its removal, and your git name and email there (BLG-1568).
  'factory.github.signIn': { args: z.tuple([fid]) },
  'factory.github.signOut': { args: z.tuple([fid]) },
  'factory.git.identity': { args: z.tuple([fid, z.object({ name: z.string().trim().min(1).max(120), email: z.string().trim().email().max(200) }).strict()]) },
  // The factory's own runners (admins): a subscription, a key or a local model.
  'factory.runners.add': { args: z.tuple([fid, RunnerAdd]) },
  'factory.runners.remove': { args: z.tuple([fid, z.string().min(1).max(64)]) },

  // ---- the queue
  'factory.queue.list': { args: z.tuple([fid]) },
  // Move a queued item to a position (from 1; admins, or its owner among their own).
  'factory.queue.move': { args: z.tuple([fid, queueId, z.number().int().min(1).max(10_000)]) },
  'factory.queue.cancel': { args: z.tuple([fid, queueId]) },
  'factory.queue.limits': { args: z.tuple([fid, QueueLimits]) },

  // ---- work overnight (BLG-1541)
  // An item runs unattended (or not), and opens a draft pull request when it ends (its owner).
  'factory.unattended.set': { args: z.tuple([fid, wsId, z.object({ on: z.boolean(), draftPr: z.boolean().optional() }).strict()]) },
  // Continue an item here with another Runs With, keeping its conversation: → TakeOverResult.
  'factory.takeOver': { args: z.tuple([fid, runFrom, RunsWith]) },
  // How an unattended item ended: → ItemEnding, or null when it hasn't.
  'factory.item.ending': { args: z.tuple([fid, wsId]) },
  // Ready to pick up (BLG-1617), on your own computer: Continue Here brings your work from the factory
  // with Continue On (once its turn ends when its agent is at work): → { started: true } at once.
  'factory.pickUp': { args: z.tuple([fid, z.string().regex(/^(?:wt|chat)-[0-9a-f-]{8,36}$/)]) },

  // How the factory looks after itself: cleanup, backups, disk, updates (admins, BLG-1542).
  'factory.upkeep.set': { args: z.tuple([fid, Upkeep]) },

  // ---- set it up from afar (BLG-1557)
  // The Set Up checklist: tools, sign-ins, models, projects (variable names only), history. Every member reads it.
  'factory.setup.status': { args: z.tuple([fid]) },
  // Install one tool of the fixed list, by id (admins): → installed, already, needsAdmin (a command for a terminal there), noWay or failed.
  'factory.setup.install': { args: z.tuple([fid, FactoryTool]) },
  // Add a project by its git URL (admins): cloned and made ready there.
  'factory.setup.addProject': { args: z.tuple([fid, z.string().trim().min(4).max(500).regex(/^[^\s-]\S*$/)]) },
  // A whole .env for a project there (admins): its variables kept 0600 on the factory, the names answered.
  'factory.setup.importEnv': { args: z.tuple([fid, z.string().min(1).max(200), z.string().max(100_000)]) },
  // One variable of a project there (admins): its value typed into the secret field, never shown again; '' removes it.
  'factory.setup.setVariable': { args: z.tuple([fid, z.string().min(1).max(200), z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/).max(200), z.string().max(20_000)]) },

  // ---- the mailbox for members' outside friends (BLG-1565, BLG-1577)
  // The admins' switch: Let Members Keep a Mailbox for Outside Friends.
  'factory.drop.set': { args: z.tuple([fid, z.boolean()]) },
  // A member's own switch: Keep My Messages on the factory While I'm Offline. Off: your Beluga takes what's there first, then the box goes.
  'factory.drop.mine': { args: z.tuple([fid, z.boolean()]) },
  // An admin gives the drop a new address: every outside friend is cut off at once → the new address.
  'factory.drop.newAddress': { args: z.tuple([fid]) },

  // ---- work there
  // Run my worktree's command on the factory (its tests, its build): → the queue item.
  // BLG-1538: from your app or agent, your daemon sends the worktree first and adds `sent` (the package's token, its project, where from).
  'factory.runThere': {
    args: z.tuple([
      fid,
      runFrom,
      z.string().trim().min(1).max(4000),
      z
        .object({
          sent: z.object({ token: z.string().uuid(), project: z.object({ name: z.string().min(1).max(200), origin: z.string().max(400).optional(), chat: z.literal(true).optional() }).strict(), from: z.string().min(1).max(80) }).strict().optional(),
          keep: z.boolean().optional(),
          timeoutSec: z.number().int().min(1).max(3600).optional(),
          // BLG-1668: paths or globs in the worktree to bring back (test reports, a build).
          artifacts: z.array(z.string().min(1).max(400)).max(20).optional(),
        })
        .strict()
        .optional(),
    ]),
  },
  // Do a board task on the factory, not here.
  // BLG-1537: claims it for you and notes where you do it (→ { key, title }); with a report, how it stands there (only whoever has it).
  'factory.task.doHere': { args: z.tuple([fid, taskKey, TaskReport.optional()]) },
  // Follow a factory's sentinel (its reports reach you), or stop.
  'factory.follow': { args: z.tuple([fid, sentinelId]) },
  'factory.unfollow': { args: z.tuple([fid, sentinelId]) },
  // How you sort your chats (Settings › Sidebar categories), for yours there only: your daemon says it by itself.
  'factory.sorting.set': { args: z.tuple([fid, Sorting]) },

  // ---- its chats, for your own agent's chat tools (shared/factory-chats.ts): only those you may see there
  'factory.chats.list': { args: z.tuple([fid, FactoryChatsFind]) },
  'factory.chats.read': { args: z.tuple([fid, FactoryChatChannel, FactoryChatRead]) },
  'factory.chats.search': { args: z.tuple([fid, z.string().min(1).max(200), FactoryChatsSearch]) },
  // A message from your agent to a chat you may write in: → how it reached the chat, or { refused }.
  'factory.chats.send': { args: z.tuple([fid, FactoryChatSend]) },
  // What became of a message your agent sent, by its id: waits up to this many ms for its end.
  'factory.chats.wait': { args: z.tuple([fid, z.string().uuid(), z.number().int().min(0).max(MAX_WAIT_THERE_MS)]) },

  // ---- Slack on the factory
  // The team's Slack app runs on the factory (admins), or stops there.
  'factory.slack.connect': { args: z.tuple([fid]) },
  // A new chat on the factory with your first message, as you (BLG-1682: the phone's Start Something There): → { topic: 'ws:<id>' }.
  'factory.startChat': { args: z.tuple([fid, z.string().trim().min(1).max(20_000)]) },
  'factory.slack.disconnect': { args: z.tuple([fid]) },
  // A mention handed over to the factory to run (Slack ids only).
  'factory.slack.take': { args: z.tuple([fid, SlackMention]) },
  // Your Slack account, this computer's name and your pause, for when none of your computers answers the factory: your daemon says it by itself.
  'factory.slack.mine': { args: z.tuple([fid, SlackMine]) },
} as const;
