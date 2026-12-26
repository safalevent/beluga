import { execFile } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import xtermHeadless from '@xterm/headless';
import { belugaHome } from '../core/home.js';
import { PtyProcess } from '../terminal/pty-host.js';
import { childEnv } from '../terminal/pty.js';
import { claudeCodeCommand, newerVersion } from './claude-code.js';
import { trustFolder } from './runtime/claude/terminal.js';
import { shellQuote } from './terminal-hook.js';

/**
 * Claude Code writes down what you say: Beluga runs the real `claude` in a hidden terminal, in an
 * empty folder, and uses its own voice dictation (tap mode) as you would: Space starts it, Space
 * ends it. Claude Code opens the microphone and sends the sound to Anthropic itself; Beluga never
 * sees the sign-in.
 *
 * The words come back exactly, not off the screen: Claude Code submits what it heard, and a
 * UserPromptSubmit hook keeps the words in a file and blocks the prompt, so no model ever runs.
 * The screen is read only for the words so far, and for whether it's recording.
 *
 * One process per dictation, and the next one ready behind it: opened but not listening, so it
 * listens 0.1 s after you ask (0.5 to 1.5 s without it). Only Space opens the microphone. It goes when
 * no window has asked for it for a while. A window that stops asking for the words (closed, crashed)
 * ends the one that listens.
 */

/** Tap mode came with this version. */
const SINCE_VERSION = '2.1.116';
const COLS = 400;
/** Room for hours of words: its box grows with them, and once its first line has scrolled away it can't be read. */
const ROWS = 500;
/** It stops by itself after a minute without words and after ten minutes: this long to say so, before it's taken for gone. */
const SAYS_WHY_MS = 2_500;
/** The box takes keys within this long, and shows it's recording within this long, or it isn't going to. */
const READY_MS = 8_000;
const RECORDING_MS = 4_000;
/** Submitted by itself (three words or more) within this long after Space. */
const SUBMITS_MS = 1_500;
/** Fewer words wait in the box for Return: pressed once they've stayed the same this long. */
const SETTLED_MS = 350;
const WORDS_MS = 4_000;
/** The window asks for the words a few times a second: this long without, and it's gone. */
const WINDOW_GONE_MS = 8_000;
/** After it couldn't start, the computer's own model is used at once for this long. */
const REST_MS = 10 * 60_000;
const STATUS_MS = 60_000;
/** The one ready goes this long after a window last asked for it (they ask every 4 minutes while you use it). */
const WAITS_MS = 10 * 60_000;
/** One this old is opened again, so it has your sign-in and settings of now. */
const OLD_MS = 60 * 60_000;
/** Told to end, Claude Code takes a while: ended for it after this long, so it can't keep the microphone. */
const ENDS_MS = 300;

export type ClaudeVoiceStatus = { readonly available: boolean; readonly why?: 'signed_out' | 'not_subscription' | 'old' | 'missing' | 'failed' };

/** What `claude auth status --json` and `claude --version` say about dictation: it needs a claude.ai sign-in. */
export function readVoiceStatus(auth: string, version: string): ClaudeVoiceStatus {
  const v = /(\d+\.\d+\.\d+)/.exec(version)?.[1];
  if (!v) return { available: false, why: 'missing' };
  if (newerVersion(SINCE_VERSION, v)) return { available: false, why: 'old' };
  try {
    const a = JSON.parse(auth) as { loggedIn?: unknown; authMethod?: unknown };
    if (a.loggedIn !== true) return { available: false, why: 'signed_out' };
    return a.authMethod === 'claude.ai' ? { available: true } : { available: false, why: 'not_subscription' };
  } catch {
    return { available: false, why: 'signed_out' };
  }
}

export interface VoiceScreen {
  /** The message box is there. */
  readonly ready: boolean;
  readonly recording: boolean;
  /** It stopped by itself and says so: Space goes on after the words it has. */
  readonly paused: boolean;
  /** What's in the message box, its lines joined. */
  readonly words: string;
}

/** Claude Code's screen, its lines from the top → what dictation needs from it. The box is the last ❯ line, down to the rule under it. */
export function readVoiceScreen(lines: readonly string[]): VoiceScreen {
  const at = lines.reduce((last, l, i) => (/^\s*❯/.test(l) ? i : last), -1);
  if (at < 0) return { ready: false, recording: false, paused: false, words: '' };
  const under = lines.findIndex((l, i) => i > at && /^\s*─{10,}/.test(l));
  // A menu (the trust question, a notice) has a ❯ too, but no box's rule right above it.
  const boxed = under > at && /^\s*─{10,}/.test(lines[at - 1] ?? '');
  if (!boxed) return { ready: false, recording: false, paused: false, words: '' };
  const words = [lines[at]!.replace(/^\s*❯/, ''), ...lines.slice(at + 1, under)].map((l) => l.trim()).filter(Boolean).join(' ').replace(/\s*[▁-█]\s*$/, '');
  // What Claude Code says is around the box, above or below it by version and room: never the box's own words.
  const around = lines.filter((_, i) => i < at || i > under);
  // Its dot too (⏺ on a Mac, ● elsewhere), or "·" after it: an account or a folder can be called REC.
  const recording = around.some((l) => /[●⏺]\s*REC\b|\bREC\s+·/.test(l));
  // While it records, its cursor is a bar as high as your voice (▁ to █): not a word.
  // An empty box shows an example, grey: Try "fix lint errors".
  const paused = !recording && around.some((l) => /\bdictation stopped\b/i.test(l));
  return { ready: true, recording, paused, words: /^Try "/.test(words) ? '' : words };
}

/** The hook: keeps the prompt and blocks it. Plain Node. Whatever goes wrong, it blocks (exit 2): nothing is ever asked of a model. */
const HOOK_SCRIPT = `// Beluga: keeps the words Claude Code wrote down, and stops them from being sent to a model.
import { renameSync, writeFileSync } from 'node:fs';
let body = '';
const proc = process;
proc.stdin.setEncoding('utf8');
proc.stdin.on('data', (chunk) => (body += chunk));
proc.stdin.on('end', () => {
  try {
    const to = proc.argv[2];
    writeFileSync(to + '.part', JSON.stringify({ prompt: String(JSON.parse(body).prompt ?? '') }), { mode: 0o600 });
    renameSync(to + '.part', to);
  } catch {}
  proc.stderr.write('Written down by Beluga');
  proc.exit(2);
});
`;

/** The terminal's Claude Code: only what this needs (your own settings file isn't read or changed). */
export function voiceArgs(language: string, hook: string): string[] {
  const settings = { voice: { enabled: true, mode: 'tap', autoSubmit: false }, voiceEnabled: true, language, hooks: { UserPromptSubmit: [{ hooks: [{ type: 'command', command: hook, timeout: 10 }] }] } };
  return ['--setting-sources', '', '--strict-mcp-config', '--tools', '', '--settings', JSON.stringify(settings)];
}

const wait = (ms: number): Promise<void> => new Promise((r) => setTimeout(r, ms));

/** One dictation: its own Claude Code, from Space to its words. */
class Dictation {
  readonly since = Date.now();
  readonly id = randomBytes(9).toString('base64url');
  private readonly out: string;
  private readonly pty: PtyProcess;
  private readonly term = new xtermHeadless.Terminal({ cols: COLS, rows: ROWS, scrollback: 0, allowProposedApi: true });
  private asked = Date.now();
  private readonly watch: ReturnType<typeof setInterval>;
  /** Listening: only then does a window have to ask for the words. */
  private listening = false;
  closed = false;
  /** Going on after it stopped by itself. */
  private going: Promise<boolean> | undefined;
  /** It couldn't go on. */
  private over = false;

  /** The box is there, or it never will be (false). */
  readonly opened: Promise<boolean>;

  constructor(
    dir: string,
    readonly language: string,
  ) {
    const cwd = path.join(dir, 'empty');
    mkdirSync(cwd, { recursive: true, mode: 0o700 });
    trustFolder(cwd);
    const script = path.join(dir, 'hook.mjs');
    writeFileSync(script, HOOK_SCRIPT, { mode: 0o600 });
    this.out = path.join(dir, `${this.id}.json`);
    this.pty = new PtyProcess({
      id: `voice-${this.id}`,
      cwd,
      shell: claudeCodeCommand(),
      args: voiceArgs(language, [process.execPath, script, this.out].map(shellQuote).join(' ')),
      // Nothing you say is kept in Claude Code's history or sessions.
      env: { ...childEnv(), CLAUDE_CODE_SKIP_PROMPT_HISTORY: '1' },
      cols: COLS,
      rows: ROWS,
    });
    this.pty.onData((d) => this.term.write(d));
    this.term.onData((d) => this.pty.write(d));
    this.watch = setInterval(() => {
      if (this.listening && Date.now() - this.asked > WINDOW_GONE_MS) this.close();
    }, 1_000);
    this.watch.unref?.();
    this.opened = this.until(() => this.screen().ready, READY_MS);
  }

  get alive(): boolean {
    return !this.closed && this.pty.running;
  }

  private screen(): VoiceScreen {
    const b = this.term.buffer.active;
    return readVoiceScreen(Array.from({ length: ROWS }, (_, i) => b.getLine(b.viewportY + i)?.translateToString(true) ?? '').filter((l) => l.trim()));
  }

  private async until(done: () => boolean, ms: number): Promise<boolean> {
    for (const end = Date.now() + ms; Date.now() < end; await wait(25)) {
      if (done()) return true;
      if (this.closed || !this.pty.running) return done();
    }
    return done();
  }

  async start(): Promise<void> {
    if (!(await this.opened) || this.closed || !this.pty.running) throw new Error('Claude Code didn’t open');
    this.pty.write(' ');
    if (!(await this.until(() => this.screen().recording, RECORDING_MS))) throw new Error('Claude Code didn’t start listening');
    this.asked = Date.now();
    this.listening = true;
  }

  /** The words so far, and whether it still listens. When it stopped by itself, it goes on, after the words it has. */
  words(): { text: string; listening: boolean } {
    this.asked = Date.now();
    const s = this.screen();
    const alive = !this.closed && this.pty.running;
    if (alive && this.listening && !s.recording && !this.over && !this.going) {
      this.going = this.goOn();
      void this.going.then((on) => {
        this.over = !on;
        this.going = undefined;
      });
    }
    return { text: s.words, listening: alive && (s.recording || Boolean(this.going)) };
  }

  private async goOn(): Promise<boolean> {
    const says = (): boolean => this.screen().paused;
    if (!(await this.until(() => says() || this.screen().recording, SAYS_WHY_MS)) || !this.listening) return false;
    if (says()) this.pty.write(' ');
    return this.until(() => this.screen().recording, RECORDING_MS);
  }

  private kept(): string | undefined {
    try {
      return (JSON.parse(readFileSync(this.out, 'utf8')) as { prompt: string }).prompt.trim();
    } catch {
      return undefined;
    }
  }

  async stop(): Promise<string> {
    this.listening = false;
    await this.going;
    try {
      const has = (): boolean => this.kept() !== undefined;
      if (this.screen().recording) {
        this.pty.write(' ');
        let last = '';
        let since = Date.now();
        await this.until(() => {
          if (has()) return true;
          const s = this.screen();
          if (s.recording || s.words !== last) {
            last = s.words;
            since = Date.now();
          }
          return Boolean(last) && last.split(' ').length < 3 && Date.now() - since >= SETTLED_MS;
        }, SUBMITS_MS);
      }
      // One or two words, or it had stopped by itself: they wait in the box for Return.
      if (!has() && this.screen().words) {
        this.pty.write('\r');
        await this.until(has, WORDS_MS);
      }
      return this.kept() ?? '';
    } finally {
      this.close();
    }
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.listening = false;
    clearInterval(this.watch);
    const pid = this.pty.pid;
    this.pty.dispose();
    if (pid && process.platform !== 'win32') {
      setTimeout(() => {
        try {
          process.kill(pid, 'SIGKILL');
        } catch {
          // It has gone by itself.
        }
      }, ENDS_MS);
    }
    this.term.dispose();
    for (const f of [this.out, `${this.out}.part`]) rmSync(f, { force: true });
  }
}

const say = (args: readonly string[]): Promise<string> =>
  new Promise((resolve) => {
    execFile(claudeCodeCommand(), [...args], { windowsHide: true, timeout: 10_000, env: childEnv() }, (_err, stdout) => resolve(String(stdout ?? '')));
  });

export class ClaudeVoice {
  private now: Dictation | undefined;
  private next: { readonly d: Dictation; readonly timer: ReturnType<typeof setTimeout> } | undefined;
  private known: { readonly at: number; readonly status: ClaudeVoiceStatus } | undefined;
  private failedAt = 0;
  /** Counts starts and cancels: one cancelled before its terminal opened never opens it. */
  private turn = 0;

  constructor(private readonly dirOf: () => string = () => path.join(belugaHome(), 'voice', 'claude')) {}

  async status(): Promise<ClaudeVoiceStatus> {
    if (Date.now() - this.failedAt < REST_MS) return { available: false, why: 'failed' };
    if (this.known && Date.now() - this.known.at < STATUS_MS) return this.known.status;
    const [auth, version] = await Promise.all([say(['auth', 'status', '--json']), say(['--version'])]);
    const status = readVoiceStatus(auth, version);
    this.known = { at: Date.now(), status };
    return status;
  }

  /** Listening from when this answers. It throws when it can't: the computer's own model writes it down instead. */
  async start(language: string): Promise<{ id: string }> {
    const mine = ++this.turn;
    const status = await this.status();
    if (mine !== this.turn) throw new Error('Cancelled');
    if (!status.available) throw new Error(`Claude can’t write this down (${status.why})`);
    this.now?.close();
    const d = (this.now = this.takeNext(language) ?? new Dictation(this.dirOf(), language));
    try {
      await d.start();
      return { id: d.id };
    } catch (e) {
      // Cancelled while it opened isn't a failure.
      if (!d.closed) this.failedAt = Date.now();
      d.close();
      throw e;
    }
  }

  /** The one waiting, when it's for this language and still there. */
  private takeNext(language: string): Dictation | undefined {
    const n = this.next;
    this.next = undefined;
    if (!n) return undefined;
    clearTimeout(n.timer);
    if (n.d.language === language && n.d.alive && Date.now() - n.d.since < OLD_MS) return n.d;
    n.d.close();
    return undefined;
  }

  /** You may speak soon: have one waiting, its microphone closed. Never throws; asked again, it waits longer. */
  async warm(language: string): Promise<void> {
    if (!(await this.status()).available) return;
    const d = this.takeNext(language) ?? new Dictation(this.dirOf(), language);
    const timer = setTimeout(() => {
      if (this.next?.d === d) this.next = undefined;
      d.close();
    }, WAITS_MS);
    timer.unref?.();
    this.next = { d, timer };
  }

  words(id: string): { text: string; listening: boolean } {
    return this.now?.id === id ? this.now.words() : { text: '', listening: false };
  }

  async stop(id: string): Promise<{ text: string }> {
    const d = this.now?.id === id ? this.now : undefined;
    if (!d) return { text: '' };
    const text = await d.stop();
    void this.warm(d.language).catch(() => undefined);
    return { text };
  }

  /** Throw it away, also one still opening. */
  cancel(): void {
    this.turn++;
    const d = this.now;
    this.now = undefined;
    if (!d || d.closed) return;
    d.close();
    void this.warm(d.language).catch(() => undefined);
  }
}

let shared: ClaudeVoice | undefined;
export const claudeVoice = (): ClaudeVoice => (shared ??= new ClaudeVoice());
