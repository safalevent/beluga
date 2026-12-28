import { isUtf8 } from 'node:buffer';
import { createHash } from 'node:crypto';
import { constants, promises as fs, readFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import { readNewest } from '../core/place-file.js';
import { isChromeTool } from '../agent/chrome.js';
import type { OwnTool, OwnTools } from '../agent/own-tools.js';
import { insideFolder, mentionsSecret } from '../agent/policy.js';
import { isSignInStore, signInStoreVeto } from '../agent/sign-in-stores.js';
import { type ShellRunner, keepTail, runShell } from '../core/peer-run.js';
import { expandPath } from '../core/remote-work.js';
import { MentionAsk } from '../core/slack/protocol.js';
import { isNeverSent, isSecretPath, realOf, lookAhead, placeOf } from '../core/shares.js';
import { writeJson } from '../net/mesh/files.js';
import { THIS_COMPUTER } from '../shared/assistant.js';
import { type AskAck, type ComputerAnswer, ComputerAsk, type ComputerWant, type FactoryAlways, MAX_ASK_FILE_BYTES, MAX_ASK_SECONDS, NOT_KNOWN, TOOL_SECONDS } from '../shared/computer-ask.js';
import { redactSecrets, redactTokens } from '../shared/steps.js';
import { isEnvFileName } from '../workspaces/env.js';
import { git } from '../workspaces/git.js';
import { BranchRefused, openBranch } from './asked-branch.js';
import { placeFor, putFile } from './asked-file.js';
import { callShown, chromePageRefused, foundText, inputShown, namesSecret, offered, pathsIn, serverLabel, toolAnswer, toolLabel } from './asked-tools.js';
import { refusedOnThisMac } from './env-send.js';
import type { FactoryChat, FactoryChats } from './factory-chats.js';

/**
 * What an agent on a factory gets of this computer (BLG-1701). It runs there for you, and asks here
 * over your app's one link. This computer decides every request by itself, as if the factory were
 * hostile and its agent told what to ask by somebody else:
 *
 * - only for a chat you wrote in from here, for a while after your last message there, never after
 *   Stop (factory-chats.ts, this computer's own record);
 * - sent without asking: your projects' names and git status, which tools you have, and a file that holds no secret in a
 *   project your own words mentioned in that chat;
 * - asks you first: any other file, every command, every call of a tool of your MCP servers (it runs
 *   here, on your own sign-ins; BLG-1703). Always covers one project's files, one exact plain command
 *   in one project, or one tool that only reads, for that one factory. Your Chrome is asked for once
 *   per message of yours. Allow for this message covers its commands in one project, as long;
 * - asks you each time: a branch it wants pushed with your GitHub (asked-branch.ts), a file it wants to
 *   put here (asked-file.ts), and its chat coming here;
 * - your own Slack mentions, handed to this computer to start (BLG-1783): no card, as the factory sends
 *   ids only and this computer reads the message from Slack and checks that you wrote it;
 * - never, and never asked: keys, sign-ins, .env files (they have their own ask), git's own files,
 *   Beluga's folder. By the path named and by where it really leads, before the ask and at the read.
 */

/** How long a card waits for you before the agent goes on without it. */
export const ANSWER_MS = 5 * 60_000;
const DEFAULT_SECONDS = 60;
/** One yes to your Chrome, or to a message's commands, lasts this long, and never past the message it was for. */
const MESSAGE_MS = 60 * 60_000;
/** How long a mention this computer has waits to be given to it. */
const GO_MS = 10_000;
const MAX_WAITING = 3;
const MAX_AT_ONCE = 6;
/** What one message of yours lets its agent take, asked or not. */
const PER_MESSAGE = { requests: 200, bytes: 20 * 1024 * 1024 } as const;
const MAX_LISTED = 500;
const MAX_PROJECTS = 100;
const MAX_CHANGED = 30;
const GIT_MS = 4_000;
/** Only messages you sent make one, so a factory can't push yours out. */
const KEPT_SPENT = 1000;

/** Characters that hide or reorder what a card shows: control, zero-width, bidi. */
const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]| {8}/u;
/** What makes a command more than one plain program and its words: no Always for it. */
const SHELL_SYNTAX = /[;|&<>()!#]/;
/** What the shell replaces before it runs: the card would show other words than the ones that run. */
const EXPANDS = /[$`*?[\]{}\\]/;
/** Password stores and browsers' sign-ins the path checks elsewhere don't name. */
const SIGN_INS = /(^|[\\/])(\.password-store|\.mozilla|\.terraform\.d|\.vault-token|\.claude\.json|share[\\/]keyrings)([\\/]|$)|(^|[\\/])(login data|cookies(\.sqlite)?|logins\.json|key[34]\.db)$|(^|[\\/])\.(cargo|gem)[\\/]credentials/i;
/** More of what is a key, a sign-in or a .env by another spelling (a backup, a copy). */
const SECRET_NAME = /^(\.env(?!\.(example|sample|template|dist|defaults)$).*|\.dev\.vars.*|id_(rsa|ed25519|ecdsa|dsa)(?!\.pub$).*|[._]netrc|\.htpasswd|kubeconfig.*)$/i;
/** A file whose name says it often holds a secret: always asked for, with no Always. */
const OFTEN_SECRET = /secret|credential|password|passwd|private|service[-_]?account|\.tfstate|\.tfvars|^\.yarnrc|^env\.(?![cm]?[jt]sx?$|d\.ts$)|\.(sqlite3?|db|sql|dump|bak|log|har)$/i;
/** `password = "…"`, `API_KEY=…` with a value written out: the same. */
const WRITTEN_SECRET = /(?:password|passwd|secret|token|api[_-]?key)["']?\s*[:=]\s*["'][^"'\s]{6,}["']|^[ \t]*(?:export )?\w{0,60}(?:TOKEN|SECRET|PASSWORD|KEY)=\S{6,}/im;
const SIGN_IN_COMMAND = /\bsecurity\s+(find|dump|export)|\bgh\s+auth\s+token|\bgit\s+credential|\bop\s+(read|item)|\bpass\s+show/i;

export interface AskCard {
  readonly title: string;
  /** Exactly the path or the command. */
  readonly detail: string;
  readonly why: string;
  /** Offers Always for this project (or this tool). */
  readonly project?: string;
  /** Offers Allow for this message: its other commands in that project too. */
  readonly message?: boolean;
  readonly factory: { readonly id: string; readonly name: string; readonly chat: string };
}

interface Project {
  readonly name: string;
  readonly root: string;
  readonly base?: string;
}

/** Where a path really is: the innermost project it is in, and that project's real folder. */
interface Place {
  readonly real: string;
  readonly project?: Project;
  readonly root?: string;
}

export interface FactoryAsksDeps {
  readonly chats: Pick<FactoryChats, 'turn' | 'stopped' | 'forget'>;
  readonly projects: () => readonly Project[];
  readonly factoryName: (id: string) => string;
  /** Your answer on a card; `signal` takes the card back (then the answer is no). */
  readonly ask: (card: AskCard, signal: AbortSignal) => Promise<'yes' | 'no' | 'project' | 'message'>;
  /** Bring a chat from that factory here, once its turn ends; what went wrong is said to you, not to the factory. */
  readonly bring?: (factory: string, chat: string) => void;
  /** A chat's title there, as your app lists it. */
  readonly chatTitle?: (factory: string, chat: string) => string | undefined;
  /** Where Always is kept. */
  readonly file: string;
  readonly run?: ShellRunner;
  /** A Slack mention the factory offers: how to start it here, or undefined when it isn't yours to start here. */
  readonly mention?: (factory: string, ask: MentionAsk) => (() => Promise<void>) | undefined;
  /** Your MCP servers' tools, through your own Claude Code (undefined: it isn't here). */
  readonly tools?: () => OwnTools | undefined;
  /** Your launch flags leave Chrome on. */
  readonly chrome?: () => boolean;
  readonly now?: () => number;
  readonly home?: string;
  readonly answerMs?: number;
  /** Paths and commands only, never what a file holds. */
  readonly log?: (line: string) => void;
}

/** One factory's link, as member-link.ts hands its requests over. */
export interface AskPort {
  readonly heard: (id: string, ask: unknown, reply: AskReply) => void;
  readonly stop: (id: string) => void;
  /** The mention this computer said it has is its own to start now. */
  readonly go?: (id: string) => void;
  /** The link went: whatever waits or runs for it ends. */
  readonly gone: () => void;
}
export interface AskReply {
  readonly ack: (state: AskAck) => void;
  readonly answer: (answer: ComputerAnswer) => void;
}

interface Job {
  readonly factory: string;
  readonly chat: string;
  readonly turn: FactoryChat;
  readonly signal: AbortSignal;
  readonly asking: () => void;
}
interface Live {
  readonly factory: string;
  readonly chat: string;
  readonly stop: AbortController;
}
interface Spent {
  readonly requests: number;
  readonly bytes: number;
  readonly declined: ReadonlySet<string>;
  /** When you let this message's agent use your Chrome. */
  readonly chromeAt?: number;
  /** The projects (by folder) you let this message's agent run commands in, and when. */
  readonly commandsAt?: Readonly<Record<string, number>>;
}

const Always = z.object({ id: z.string(), factory: z.string(), factoryName: z.string(), root: z.string(), project: z.string(), command: z.string().optional(), tool: z.string().optional(), setup: z.string().optional() });
const Kept = z.object({ v: z.literal(1), always: z.array(Always).max(1000) });

const refused = (text: string): ComputerAnswer => ({ state: 'refused', text });
const sent = (text: string): ComputerAnswer => ({ state: 'sent', text });
/** What an answer takes of a message's limit: its pictures as they cross the link. */
const sizeOf = (a: ComputerAnswer): number => Buffer.byteLength(a.text) + (a.pictures ?? []).reduce((sum, p) => sum + p.data.length, 0);
const SECRET = `Refused: keys, sign-ins, .env files, git’s own files and Beluga’s folder never leave ${THIS_COMPUTER} this way. Nobody was asked. Go on without it.`;
const BUSY = 'Other requests wait for the user’s answer. Go on, and ask again later.';
const NOT_THERE = 'There is no file or folder there that can be sent.';

/** Never sent, by this path as it is written. `within`: judged from its project's folder. */
function neverSent(abs: string, within?: string, real?: string): boolean {
  const own = within ? path.relative(within, abs) : abs;
  const name = path.basename(abs);
  return isEnvFileName(name) || /\.env$/i.test(name) || SECRET_NAME.test(name) || isSecretPath(abs, real) || isNeverSent(abs, real) || isSignInStore(abs) || refusedOnThisMac(own) !== undefined || SIGN_INS.test(own) || own.split(/[\\/]/).some((s) => /^\.(git|beluga|klaude?)$/i.test(s.replace(/[. ]+$/, '')));
}

/**
 * A command that names what never leaves, by any of its words and where each leads. It can only judge
 * the words: a program allowed to run reads what it likes, and the card says so.
 */
function secretCommand(command: string, cwd: string, home: string): boolean {
  if (mentionsSecret(command.toLowerCase()) || SIGN_IN_COMMAND.test(command) || signInStoreVeto('Bash', { command }, cwd)) return true;
  const split = (text: string): string[] => text.split(/[\s=:;|&<>()`,]+/).filter(Boolean);
  // With the quotes as they are taken out by the shell, and as they split it.
  const words = new Set([...split(command.replace(/['"]/g, '')), ...split(command.replace(/['"]/g, ' '))]);
  for (const w of words) {
    const abs = /^~([\\/]|$)/.test(w) ? expandPath(w, home) : path.resolve(cwd, w);
    // Its links followed as far as it exists: a file not there yet may be by the time it runs.
    const real = realOf(abs);
    if ([abs, real].some((p) => neverSent(p, insideFolder(cwd, p) ? cwd : undefined, real))) return true;
  }
  return false;
}

export class FactoryAsks {
  private readonly live = new Map<string, Live>();
  private readonly spent = new Map<string, Spent>();
  private waiting = new Map<string, number>();
  /** Mentions this computer has, not given to it yet. */
  private readonly offered = new Map<string, { readonly factory: string; readonly settle: (go: boolean) => void }>();

  constructor(private readonly deps: FactoryAsksDeps) {}

  port(factory: string): AskPort {
    const key = (id: string): string => `${factory} ${id}`;
    return {
      heard: (id, ask, reply) => void this.take(factory, key(id), ask, reply),
      stop: (id) => {
        this.live.get(key(id))?.stop.abort();
        this.offered.get(key(id))?.settle(false);
      },
      go: (id) => this.offered.get(key(id))?.settle(true),
      gone: () => {
        this.end((l) => l.factory === factory);
        for (const o of [...this.offered.values()]) if (o.factory === factory) o.settle(false);
      },
    };
  }

  /** You pressed Stop in that chat (none: everywhere on that factory): nothing more for it until you write there again. */
  stopped(factory: string, chat?: string): void {
    this.deps.chats.stopped(factory, chat);
    this.end((l) => l.factory === factory && (chat === undefined || l.chat === chat));
  }

  /** You left the factory: its chats and its Always go. */
  left(factory: string): void {
    this.end((l) => l.factory === factory);
    this.deps.chats.forget(factory);
    if (this.always().some((a) => a.factory === factory)) this.keepOnly((a) => a.factory !== factory);
  }

  always(): FactoryAlways[] {
    try {
      const kept = Kept.safeParse(JSON.parse(readNewest(this.deps.file)));
      return kept.success ? kept.data.always : [];
    } catch {
      return [];
    }
  }

  /** Take an Always back → the ones left. */
  forget(id: string): FactoryAlways[] {
    return this.keepOnly((a) => a.id !== id);
  }

  private keepOnly(which: (a: FactoryAlways) => boolean): FactoryAlways[] {
    const left = this.always().filter(which);
    writeJson(this.deps.file, { v: 1, always: left });
    return left;
  }

  private end(which: (l: Live) => boolean): void {
    for (const l of [...this.live.values()]) if (which(l)) l.stop.abort();
  }

  private async take(factory: string, key: string, raw: unknown, reply: AskReply): Promise<void> {
    const mention = MentionAsk.safeParse(raw);
    if (mention.success) return this.mention(factory, key, mention.data, reply);
    const parsed = ComputerAsk.safeParse(raw);
    if (!parsed.success) return reply.answer(refused(NOT_KNOWN));
    const { chat, want } = parsed.data;
    const turn = this.deps.chats.turn(factory, chat);
    if (!turn) return reply.answer({ state: 'not_here', text: '' });
    if (this.live.has(key) || [...this.live.values()].filter((l) => l.factory === factory).length >= MAX_AT_ONCE) return reply.answer(refused('Too many requests at once. Wait for the ones before it.'));
    const stop = new AbortController();
    this.live.set(key, { factory, chat, stop });
    reply.ack('working');
    let answer: ComputerAnswer;
    try {
      const over = this.count(factory, chat, turn, 1, 0);
      answer = over ?? (await this.decide(want, { factory, chat, turn, signal: stop.signal, asking: () => reply.ack('asking') }));
      if (answer.state === 'sent') {
        answer = this.withRoom(answer, factory, chat, turn);
        answer = this.count(factory, chat, turn, 0, sizeOf(answer)) ?? answer;
      }
    } catch (err) {
      this.deps.log?.(`factory asks: ${err instanceof Error ? err.message : String(err)}`);
      answer = refused('That could not be read there.');
    } finally {
      this.live.delete(key);
    }
    // Stopped, or the link went, while it was answered: nothing goes.
    if (stop.signal.aborted) answer = { state: 'declined', text: 'Stopped.' };
    this.deps.log?.(`factory asks: ${this.deps.factoryName(factory)}, ${chat}: ${want.kind}${want.kind === 'read' ? ` ${want.path}` : want.kind === 'run' ? ` ${want.command}` : want.kind === 'tool' ? ` ${want.tool}` : want.kind === 'branch' ? ` ${JSON.stringify(want.branch)}` : want.kind === 'save' ? ` ${JSON.stringify(want.name)}` : ''}: ${answer.state}`);
    reply.answer(answer);
  }

  /** A Slack mention of yours: this computer says it has it, and starts it only once it is told to go (ask-member.ts). */
  private async mention(factory: string, key: string, ask: MentionAsk, reply: AskReply): Promise<void> {
    const start = this.offered.has(key) ? undefined : this.deps.mention?.(factory, ask);
    if (!start) return reply.answer(refused('That mention can’t start on this computer.'));
    const go = await new Promise<boolean>((resolve) => {
      const settle = (yes: boolean): void => {
        clearTimeout(timer);
        this.offered.delete(key);
        resolve(yes);
      };
      const timer = setTimeout(() => settle(false), GO_MS);
      this.offered.set(key, { factory, settle });
      reply.ack('working');
    });
    if (!go) return;
    try {
      await start();
      reply.answer(sent(''));
    } catch (err) {
      this.deps.log?.(`factory asks: a mention didn’t start: ${err instanceof Error ? err.message : String(err)}`);
      reply.answer(refused('That mention didn’t start on this computer.'));
    }
  }

  private decide(want: ComputerWant, job: Job): Promise<ComputerAnswer> {
    if (want.kind === 'projects') return this.projects(job);
    if (want.kind === 'find' || want.kind === 'tool') return this.tool(want, job);
    if (want.kind === 'branch') return this.branch(want, job);
    if (want.kind === 'save') return this.save(want, job);
    if (want.kind === 'take') return this.bringHere(job);
    return want.kind === 'read' ? this.read(want, job) : this.command(want, job);
  }

  /** Without its pictures when they are more than this message has left: its text still goes. */
  private withRoom(answer: ComputerAnswer, factory: string, chat: string, turn: FactoryChat): ComputerAnswer {
    if (!answer.pictures || this.spentOf(factory, chat, turn).bytes + sizeOf(answer) <= PER_MESSAGE.bytes) return answer;
    return sent(`${answer.text}\n[images left out: this message’s agent has taken almost as much from that computer as one message allows. The user’s next message allows more.]`);
  }

  /** Count what a message's agent took; past its limit, why it gets no more. */
  private count(factory: string, chat: string, turn: FactoryChat, requests: number, bytes: number): ComputerAnswer | undefined {
    const now = this.spentOf(factory, chat, turn);
    const next = { ...now, requests: now.requests + requests, bytes: now.bytes + bytes };
    this.keepSpent(factory, chat, turn, next);
    if (next.requests <= PER_MESSAGE.requests && next.bytes <= PER_MESSAGE.bytes) return undefined;
    return refused('This message’s agent has taken as much from that computer as one message allows. The user’s next message allows more.');
  }

  /** Kept per message, so a request still waiting from an older one never resets the newer one's. */
  private spentOf(factory: string, chat: string, turn: FactoryChat): Spent {
    return this.spent.get(`${factory} ${chat} ${turn.at}`) ?? { requests: 0, bytes: 0, declined: new Set() };
  }

  private keepSpent(factory: string, chat: string, turn: FactoryChat, spent: Spent): void {
    const key = `${factory} ${chat} ${turn.at}`;
    this.spent.delete(key);
    this.spent.set(key, spent);
    if (this.spent.size > KEPT_SPENT) this.spent.delete(this.spent.keys().next().value!);
  }

  // ---- names and git status

  private async projects(job: Job): Promise<ComputerAnswer> {
    const all = this.deps.projects().filter((p) => p.root).slice(0, MAX_PROJECTS);
    const lines = await Promise.all(all.map((p) => this.status(p, job.turn.mentioned.includes(p.root))));
    return sent(lines.join('\n') || 'No projects.');
  }

  private async status(p: Project, mentioned: boolean): Promise<string> {
    const name = `${p.name}${mentioned ? ' (mentioned in this chat)' : ''}`;
    const out = await git(p.root, ['--no-optional-locks', '-c', 'core.fsmonitor=false', '-c', 'core.hooksPath=/dev/null', 'status', '--porcelain', '--branch', '--ignore-submodules=all'], GIT_MS).catch(() => undefined);
    if (out === undefined) return `${name}: no git status`;
    const [head = '', ...files] = out.split('\n').filter(Boolean);
    const line = `${name}: ${head.replace(/^## /, '')}, ${files.length ? `${files.length} changed` : 'clean'}`;
    if (!mentioned) return line;
    await lookAhead(p.root, files.map((f) => f.slice(3).replace(/^"|"$/g, '')));
    const shown = files.filter((f) => !neverSent(path.join(p.root, f.slice(3).replace(/^"|"$/g, '')), p.root)).slice(0, MAX_CHANGED);
    return [line, ...shown.map((f) => `  ${f}`)].join('\n');
  }

  // ---- a file or a folder

  private async read(want: Extract<ComputerWant, { kind: 'read' }>, job: Job): Promise<ComputerAnswer> {
    if (HIDDEN.test(want.path)) return refused('That path has characters that can’t be shown.');
    const home = this.deps.home ?? os.homedir();
    const whole = path.isAbsolute(want.path) || /^~([\\/]|$)/.test(want.path);
    const named = whole ? undefined : this.projectFor(want.project, job.turn);
    if (named && 'state' in named) return named;
    const abs = named ? path.resolve(named.root, want.path) : expandPath(want.path, home);
    const at = await this.placeOf(abs);
    await lookAhead('', [abs]);
    if (!at) return refused(neverSent(abs, this.around(abs)?.root) ? SECRET : this.full(job.factory) ? BUSY : NOT_THERE);
    if (this.secret(abs, at)) return refused(SECRET);
    const sensitive = at.project !== undefined && (await this.sensitive(at));
    const free = at.project !== undefined && job.turn.mentioned.includes(at.project.root);
    if (sensitive || (!free && !this.allowed(job.factory, at.project, undefined))) {
      const covers = sensitive ? undefined : at.project;
      const name = this.deps.factoryName(job.factory);
      const no = await this.confirm(`read ${at.real}`, job, {
        title: `The agent on ${name} wants to read a file on ${THIS_COMPUTER}`,
        detail: at.real === abs ? abs : `${at.real}\n(asked for as ${abs})`,
        why: `It works in your chat there. What is sent stays in that chat, for everyone on ${name} who can open it.${sensitive ? ' It looks like it holds a secret.' : covers ? ` Always covers the files of ${covers.name} that hold no secrets.` : ''}`,
        ...(covers ? { project: covers.name } : {}),
        factory: { id: job.factory, name, chat: job.chat },
      }, covers ? { root: covers.root, project: covers.name } : undefined);
      if (no) return no;
    }
    return this.contents(abs, at);
  }

  /** A file of a project that may hold a secret, by its name or its words: asked for, whatever else would send it. */
  private async sensitive(at: Place): Promise<boolean> {
    const info = await fs.lstat(at.real);
    if (!info.isFile()) return false;
    if (OFTEN_SECRET.test(path.relative(at.root ?? '', at.real)) && !/\.([cm]?[jt]sx?|py|rb|go|rs|java|kt|swift|css|html|mdx?)$/i.test(at.real)) return true;
    const file = await fs.open(at.real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const buffer = Buffer.alloc(Math.min(info.size, MAX_ASK_FILE_BYTES));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      const text = buffer.subarray(0, bytesRead).toString('utf8');
      return WRITTEN_SECRET.test(text) || redactTokens(text) !== text;
    } finally {
      await file.close();
    }
  }

  /** Read now: the same place as was decided on, opened without following a link, and checked once open. */
  private async contents(abs: string, at: Place): Promise<ComputerAnswer> {
    const { real } = at;
    if ((await fs.realpath(abs).catch(() => undefined)) !== real || this.secret(abs, at)) return refused(NOT_THERE);
    const info = await fs.lstat(real);
    if (info.isDirectory()) return this.folder(at);
    if (!info.isFile()) return refused(NOT_THERE);
    const file = await fs.open(real, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0));
    try {
      const st = await file.stat();
      const again = await fs.realpath(real);
      const there = await fs.stat(again);
      if (!st.isFile() || again !== real || there.ino !== st.ino || there.dev !== st.dev) return refused(NOT_THERE);
      const buffer = Buffer.alloc(Math.min(st.size, MAX_ASK_FILE_BYTES));
      const { bytesRead } = await file.read(buffer, 0, buffer.length, 0);
      const text = textOf(buffer.subarray(0, bytesRead), st.size > bytesRead);
      if (text === undefined) return refused('That is not a text file. Only text is sent.');
      const safe = redactTokens(text);
      const notes = [...(st.size > bytesRead ? [`the first ${Math.round(bytesRead / 1024)} KB of ${Math.round(st.size / 1024)} KB`] : []), ...(safe === text ? [] : ['keys and tokens in it left out'])];
      return sent(notes.length ? `[${notes.join('; ')}]\n${safe}` : safe);
    } finally {
      await file.close();
    }
  }

  private async folder({ real, root }: Place): Promise<ComputerAnswer> {
    const entries = await fs.readdir(real, { withFileTypes: true });
    await lookAhead(real, entries.map((e) => e.name));
    const names = entries.filter((e) => !neverSent(path.join(real, e.name), root)).map((e) => (e.isDirectory() ? `${e.name}/` : e.name)).sort();
    const more = names.length - MAX_LISTED;
    return sent([...names.slice(0, MAX_LISTED), ...(more > 0 ? [`… and ${more} more`] : [])].join('\n') || '(empty)');
  }

  // ---- a command

  private async command(want: Extract<ComputerWant, { kind: 'run' }>, job: Job): Promise<ComputerAnswer> {
    const { command } = want;
    if (HIDDEN.test(command)) return refused('Give one command on one line, with no hidden characters.');
    const project = this.projectFor(want.project, job.turn);
    if ('state' in project) return project;
    const cwd = await fs.realpath(project.root).catch(() => undefined);
    if (!cwd || isSecretPath(cwd, cwd)) return refused(NOT_THERE);
    if (EXPANDS.test(command)) return refused('Write the command out in full: no $, *, ?, [ ], { }, backquotes or backslashes, so the user sees exactly what runs.');
    if (secretCommand(command, cwd, this.deps.home ?? os.homedir())) return refused(SECRET);
    if (!this.allowed(job.factory, project, command) && !this.forMessage(job, project.root)) {
      const name = this.deps.factoryName(job.factory);
      const plain = !SHELL_SYNTAX.test(command);
      const no = await this.confirm(`run ${project.root} ${command}`, job, {
        title: `The agent on ${name} wants to run a command in ${project.name} on ${THIS_COMPUTER}`,
        detail: command,
        why: `It runs in ${project.root}, as you: it can read whatever you can, also keys and .env files. Its output goes to your chat there, for everyone on ${name} who can open it.${plain ? ' Always covers exactly this command, in this project.' : ' There is no Always for a command with shell signs (; & | < > ( ) ! #).'} Allow for this message lets it run any command in this project without asking, as you, until you write there again, press Stop, or an hour passes.`,
        message: true,
        ...(plain ? { project: project.name } : {}),
        factory: { id: job.factory, name, chat: job.chat },
      }, plain ? { root: project.root, project: project.name, command } : undefined, project.root);
      if (no) return no;
    }
    const seconds = Math.min(MAX_ASK_SECONDS, want.timeoutSec ?? DEFAULT_SECONDS);
    const res = await (this.deps.run ?? runShell)(command, cwd, seconds * 1000, job.signal);
    const kept = keepTail(res.output);
    const head = res.timedOut ? `Stopped after ${seconds} s` : `Exit code ${res.exitCode ?? '?'}`;
    return sent(`${head}${res.truncated || kept.truncated ? ' (the end of a long output)' : ''}\n${redactSecrets(kept.text) || '(no output)'}`);
  }

  /** You let this message's agent run commands in that project. */
  private forMessage(job: Job, root: string): boolean {
    const at = this.spentOf(job.factory, job.chat, job.turn).commandsAt?.[root];
    return at !== undefined && (this.deps.now ?? Date.now)() - at < MESSAGE_MS;
  }

  // ---- a branch, a file, or its chat, coming here

  /** What the card shows is read from what came, and that is what is pushed. */
  private async branch(want: Extract<ComputerWant, { kind: 'branch' }>, job: Job): Promise<ComputerAnswer> {
    const project = this.projectFor(want.project, job.turn);
    if ('state' in project) return project;
    if (this.full(job.factory)) return refused(BUSY);
    try {
      const offered = await openBranch(project.root, project.base, want.branch, want.bundle);
      try {
        const name = this.deps.factoryName(job.factory);
        const no = await this.confirm(`push ${project.root} ${want.branch} ${want.bundle.length}`, job, {
          title: `The agent on ${name} wants to push a branch of ${project.name} with your git sign-in`,
          detail: offered.detail,
          why: `${THIS_COMPUTER} pushes exactly these commits, never forced. Your own files in ${project.name} stay as they are.${offered.runsThere ? ' It changes what the server runs by itself after a push (its workflows): read those first.' : ''}`,
          factory: { id: job.factory, name, chat: job.chat },
        }, undefined);
        return no ?? sent(await offered.push());
      } finally {
        offered.close();
      }
    } catch (err) {
      if (err instanceof BranchRefused) return refused(err.message);
      throw err;
    }
  }

  private async save(want: Extract<ComputerWant, { kind: 'save' }>, job: Job): Promise<ComputerAnswer> {
    const project = want.project ? this.projectFor(want.project, job.turn) : undefined;
    if (project && 'state' in project) return project;
    const top = project?.root ?? path.join(this.deps.home ?? os.homedir(), 'Downloads');
    const to = await placeFor(top, want.to, want.name);
    if ('refused' in to) return refused(to.refused);
    await lookAhead('', [to.file]);
    if (neverSent(to.file, project?.root)) return refused(SECRET);
    const bytes = Buffer.from(want.data, 'base64');
    const name = this.deps.factoryName(job.factory);
    const no = await this.confirm(`save ${to.file}`, job, {
      title: `The agent on ${name} wants to save a file on ${THIS_COMPUTER}`,
      detail: `${to.file}\n${bytes.length < 1024 ? `${bytes.length} bytes` : `${Math.round(bytes.length / 1024)} KB`}`,
      why: `It comes from your chat on ${name}. Nothing is there now, so nothing is replaced. Open it only if you expected it.`,
      factory: { id: job.factory, name, chat: job.chat },
    }, undefined);
    if (no) return no;
    // Looked at again: the folder may be another one by now.
    const now = await placeFor(top, want.to, want.name);
    if ('refused' in now || now.file !== to.file) return refused('The folder there changed meanwhile. Nothing was saved.');
    await putFile(to.file, bytes);
    return sent(`Saved as ${to.file}.`);
  }

  /** The chat it asks from, and no other. */
  private async bringHere(job: Job): Promise<ComputerAnswer> {
    if (!this.deps.bring) return refused('A chat can’t be moved there.');
    const name = this.deps.factoryName(job.factory);
    const title = this.deps.chatTitle?.(job.factory, job.chat)?.replace(/[\p{Cc}\p{Cf}\u2028\u2029]/gu, ' ').slice(0, 120);
    const no = await this.confirm('take', job, {
      title: `The agent on ${name} wants to continue your chat on ${THIS_COMPUTER}`,
      detail: `${title ? `“${title}”` : 'The chat it works in'} comes with its branch, its changes not committed, its scratch files and its conversation.`,
      why: `It comes once its turn there ends, and goes on here with your own agent. The one on ${name} goes to the Archive there.`,
      factory: { id: job.factory, name, chat: job.chat },
    }, undefined);
    if (no) return no;
    this.deps.bring(job.factory, job.chat);
    return sent('The user allowed it. The chat moves there when this turn ends. Finish your reply now; the conversation goes on there.');
  }

  // ---- your own tools

  /** Your servers, and those of the projects this chat mentioned. */
  private async tool(want: Extract<ComputerWant, { kind: 'find' | 'tool' }>, job: Job): Promise<ComputerAnswer> {
    const own = this.deps.tools?.();
    if (!own) return refused('Claude Code isn’t set up on that computer, so it has no tools to offer.');
    const { mentioned } = job.turn;
    const chrome = this.deps.chrome?.() ?? true;
    const list = await stopped(own.list(mentioned, chrome, want.kind === 'find'), job.signal);
    if (want.kind === 'find') return sent(foundText(list, want.query));
    const tool = offered(list).find((t) => t.name === want.tool);
    if (!tool) return refused('They have no tool of that name that can be used from here. Search with find first, and give the whole name it shows.');
    const home = this.deps.home ?? os.homedir();
    const paths = pathsIn(want.input, mentioned, home);
    await lookAhead('', paths);
    if (paths.some((p) => neverSent(p, this.around(p)?.root) || neverSent(placeOf(p)))) return refused(SECRET);
    if (chromePageRefused(tool.name, want.input)) return refused('Only http and https pages can be opened there.');
    const no = isChromeTool(tool.name) ? await this.confirmChrome(tool, want.input, job) : await this.confirmTool(tool, want.input, job);
    if (no) return no;
    const late = AbortSignal.timeout(TOOL_SECONDS * 1000);
    try {
      return { state: 'sent', ...toolAnswer(await own.call(mentioned, chrome, tool, want.input, AbortSignal.any([job.signal, late])), want.pictures === true) };
    } catch (err) {
      if (late.aborted) return refused(`The tool did not answer in ${TOOL_SECONDS} s. It may still have done it: check before you call it again.`);
      // Its own words may hold an address or a key: to this computer's log, not to the factory.
      this.deps.log?.(`factory asks: ${tool.name}: ${redactSecrets(err instanceof Error ? err.message : String(err))}`);
      return refused('The tool could not be called there. It may still have done part of it: check before you call it again.');
    }
  }

  private async confirmTool(tool: OwnTool, input: Readonly<Record<string, unknown>>, job: Job): Promise<ComputerAnswer | undefined> {
    const secret = namesSecret(input);
    const covers = tool.readOnly && !secret;
    if (covers && this.always().some((a) => a.factory === job.factory && a.tool === tool.name && a.setup === tool.setup)) return undefined;
    const name = this.deps.factoryName(job.factory);
    const [label, server] = [toolLabel(tool), serverLabel(tool.server)];
    const shown = inputShown(input);
    return this.confirm(`tool ${tool.name} ${shown}`, job, {
      title: `The agent on ${name} wants to use ${label} of your ${server}`,
      detail: callShown(tool, input),
      why: `It runs on ${THIS_COMPUTER}, signed in as you. Its answer, with any pictures in it, goes to your chat there, for everyone on ${name} who can open it.${secret ? ' It names a key, a sign-in or a .env file.' : ''}${covers ? ` ${server} says it only reads. Always covers this tool, whatever it is asked for.` : ''}`,
      ...(covers ? { project: label } : {}),
      factory: { id: job.factory, name, chat: job.chat },
    }, covers ? { root: '', project: server, tool: tool.name, setup: tool.setup } : undefined);
  }

  /** Your Chrome takes many small steps: one yes covers them, for this message and for a while, never Always. */
  private async confirmChrome(tool: OwnTool, input: Readonly<Record<string, unknown>>, job: Job): Promise<ComputerAnswer | undefined> {
    const now = this.deps.now ?? Date.now;
    const allowed = (): boolean => {
      const at = this.spentOf(job.factory, job.chat, job.turn).chromeAt;
      return at !== undefined && now() - at < MESSAGE_MS;
    };
    if (allowed()) return undefined;
    const name = this.deps.factoryName(job.factory);
    const no = await this.confirm('chrome', job, {
      title: `The agent on ${name} wants to use your Chrome`,
      detail: callShown(tool, input),
      why: `Allow lets it open, read, click and type on web pages, signed in as you, for the rest of your message’s work and at most an hour. What it reads, and pictures of the pages, go to your chat there, for everyone on ${name} who can open it. Stop ends it.`,
      factory: { id: job.factory, name, chat: job.chat },
    }, undefined);
    if (!no) this.keepSpent(job.factory, job.chat, job.turn, { ...this.spentOf(job.factory, job.chat, job.turn), chromeAt: now() });
    return no;
  }

  // ---- asking you

  /** Undefined: you allowed it. Else what the agent hears. */
  private async confirm(what: string, job: Job, card: AskCard, always: Pick<FactoryAlways, 'root' | 'project' | 'command' | 'tool' | 'setup'> | undefined, commandsIn?: string): Promise<ComputerAnswer | undefined> {
    const said = this.spentOf(job.factory, job.chat, job.turn);
    if (said.declined.has(what)) return { state: 'declined', text: 'The user declined this already. Do not ask again; go on without it.' };
    if (this.full(job.factory)) return refused(BUSY);
    this.waiting = new Map(this.waiting).set(job.factory, (this.waiting.get(job.factory) ?? 0) + 1);
    const late = AbortSignal.timeout(this.deps.answerMs ?? ANSWER_MS);
    try {
      job.asking();
      const answer = await this.deps.ask(card, AbortSignal.any([job.signal, late]));
      if (answer === 'no' && late.aborted) return { state: 'unanswered', text: 'The user has not answered. Go on without it, and say what is missing.' };
      if (answer === 'no') {
        const at = this.spentOf(job.factory, job.chat, job.turn);
        if (!job.signal.aborted) this.keepSpent(job.factory, job.chat, job.turn, { ...at, declined: new Set([...at.declined, what]) });
        return { state: 'declined', text: 'The user declined. Go on without it.' };
      }
      // Stopped, or too long after your message, by the time you said yes.
      if (job.signal.aborted || !this.deps.chats.turn(job.factory, job.chat)) return { state: 'declined', text: 'Stopped.' };
      if (answer === 'message' && commandsIn !== undefined) {
        const at = this.spentOf(job.factory, job.chat, job.turn);
        this.keepSpent(job.factory, job.chat, job.turn, { ...at, commandsAt: { ...at.commandsAt, [commandsIn]: (this.deps.now ?? Date.now)() } });
      }
      if (answer === 'project' && always) this.keep({ factory: job.factory, factoryName: card.factory.name, ...always });
      return undefined;
    } finally {
      this.waiting = new Map(this.waiting).set(job.factory, (this.waiting.get(job.factory) ?? 1) - 1);
    }
  }

  private full(factory: string): boolean {
    return (this.waiting.get(factory) ?? 0) >= MAX_WAITING;
  }

  private allowed(factory: string, project: Project | undefined, command: string | undefined): boolean {
    return project !== undefined && this.always().some((a) => a.factory === factory && a.tool === undefined && a.root === project.root && a.command === command);
  }

  private keep(a: Omit<FactoryAlways, 'id'>): void {
    const id = createHash('sha256').update(JSON.stringify([a.factory, a.root, a.command ?? null, ...(a.tool ? [a.tool, a.setup ?? null] : [])])).digest('hex').slice(0, 24);
    writeJson(this.deps.file, { v: 1, always: [...this.always().filter((x) => x.id !== id), { id, ...a }] });
  }

  // ---- where things are

  /** The project named, or the only one this chat mentioned. */
  private projectFor(name: string | undefined, turn: FactoryChat): Project | ComputerAnswer {
    const all = this.deps.projects().filter((p) => p.root);
    const found = name ? all.filter((p) => p.name.toLowerCase() === name.toLowerCase()) : all.filter((p) => turn.mentioned.includes(p.root));
    if (found.length === 1) return found[0]!;
    return refused(name && !found.length ? `There is no project called “${name}” there. Call it with no arguments for the projects.` : 'Say which project.');
  }

  /** Where it really is, and the project it is in (the innermost); undefined: not there. */
  private async placeOf(abs: string): Promise<Place | undefined> {
    const real = await fs.realpath(abs).catch(() => undefined);
    if (!real) return undefined;
    const roots = await Promise.all(this.deps.projects().filter((p) => p.root).map(async (p) => ({ p, root: await fs.realpath(p.root).catch(() => undefined) })));
    const project = roots.filter((r): r is typeof r & { root: string } => r.root !== undefined && insideFolder(r.root, real)).sort((a, b) => b.root.length - a.root.length)[0];
    return { real, ...(project ? { project: project.p, root: project.root } : {}) };
  }

  private around(abs: string): Project | undefined {
    return this.deps.projects().filter((p) => p.root && insideFolder(p.root, abs)).sort((a, b) => b.root.length - a.root.length)[0];
  }

  /** Secret by the path named, or by where it leads. */
  private secret(abs: string, at: Place): boolean {
    return neverSent(abs, this.around(abs)?.root, at.real) || neverSent(at.real, at.root, at.real);
  }
}

/** What it comes to, or an end at once when you stop it. */
function stopped<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const stop = (): void => reject(new Error('Stopped.'));
    if (signal.aborted) stop();
    signal.addEventListener('abort', stop, { once: true });
    work.then(resolve, reject).finally(() => signal.removeEventListener('abort', stop));
  });
}

/** The bytes as text; undefined: they aren't. `cut`: the last character may be in pieces. */
function textOf(bytes: Buffer, cut: boolean): string | undefined {
  if (bytes.includes(0)) return undefined;
  for (let drop = 0; drop <= (cut ? 3 : 0); drop++) {
    const part = bytes.subarray(0, bytes.length - drop);
    if (isUtf8(part)) return part.toString('utf8');
  }
  return undefined;
}

/** Which FactoryAsks serves a session (the app's daemon), so the API reaches it. */
const all = new WeakMap<object, FactoryAsks>();
export const attachFactoryAsks = (session: object, asks: FactoryAsks): void => void all.set(session, asks);
export const factoryAsksOf = (session: object): FactoryAsks | undefined => all.get(session);
