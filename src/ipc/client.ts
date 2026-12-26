import type { ClientStore } from '../client/client-store.js';
import type { Intent } from '../core/intents.js';
import type { AttachOptions, PtyLink } from '../terminal/emulator.js';
import type { Args, Method } from './api.js';
import type { Result } from './handlers.js';
import { FILE_GONE, isFileGone } from '../shared/file-gone.js';

/**
 * How a screen talks to Beluga, whether Beluga runs in the same process (tests) or in
 * the daemon (several screens at once, the Mac app). Browser-safe.
 */
/** A phone's live screen as this screen sees it (BLG-173): frames in, status, and stop. */
export interface PhoneMirror {
  onFrame(listener: (f: { b64: string; mime: string; w: number; h: number }) => void): () => void;
  /** Live video pieces (when watched with `video`): H.264 Annex B, `w`×`h` of a `sw`×`sh` screen. */
  onVideo(listener: (p: PhoneVideoPiece) => void): () => void;
  /** What Claude does on the phone meanwhile (BLG-186), in the screen's pixels. */
  onTouch(listener: (t: PhoneTouchData) => void): () => void;
  onStatus(listener: (s: PhoneMirrorStatus) => void): () => void;
  close(): void;
}

export type { PhoneTouchData } from './protocol.js';
import type { PhoneTouchData } from './protocol.js';

export interface PhoneVideoPiece {
  readonly b64: string;
  readonly key: boolean;
  readonly ts: number;
  readonly w: number;
  readonly h: number;
  readonly sw: number;
  readonly sh: number;
}

/** How the mirror is doing; `video`: live video is waiting for "Start now" on the phone, or flowing. */
export interface PhoneMirrorStatus {
  readonly on: boolean;
  readonly route?: string;
  readonly error?: string;
  readonly video?: 'asking' | 'on';
  readonly note?: string;
}

export interface BelugaClient {
  /** Which kind of screen this is. */
  readonly kind: ClientKind;
  /** The shared state plus this screen's own (what it draws). */
  readonly store: ClientStore;
  /** Every API method, grouped: `client.api.workspaces.open(id, 'chat')`. */
  readonly api: ApiProxy;
  /** Call one API method by name. */
  call<M extends Method>(method: M, ...args: Args<M>): Promise<Result<M>>;
  /** What the core asks this screen to do beyond its state (the store already shows navigation, dialogs and toasts). */
  onIntent(listener: (intent: Intent) => void): () => void;
  /** Attach to a terminal program by key (bytes both ways). */
  attachTerminal(key: string, opts?: AttachOptions): PtyLink;
  /** Watch a phone's screen live (BLG-173): frames in, until close(). */
  watchPhone(device: string, opts?: { fps?: number; max?: number; video?: boolean }): PhoneMirror;
  /** Folder this screen was started in (new stand-alone chats run here). */
  readonly launchDir: string;
  /** Detach (the core keeps running for other screens). */
  close(): void;
}

/**
 * The Mac app, a browser on the web port (set by the daemon, never claimed), a command run once
 * (`beluga web`), a test, or your own app driving this computer over its link (BLG-775, set by the
 * daemon for a device of yours, never claimed).
 */
export type ClientKind = 'mac' | 'web' | 'cli' | 'test' | 'machine';
/** What a screen may say it is in its hello. */
export type HelloKind = Exclude<ClientKind, 'web' | 'machine'>;

type Group<M> = M extends `${infer G}.${string}` ? G : never;
type NameIn<M, G extends string> = M extends `${G}.${infer N}` ? N : never;

/** The API as nested objects: `api.workspaces.open(...)` calls 'workspaces.open'. */
export type ApiProxy = {
  readonly [G in Group<Method>]: {
    readonly [N in NameIn<Method, G>]: `${G}.${N}` extends infer M extends Method ? (...args: Args<M>) => Promise<Result<M>> : never;
  };
};

export type Call = <M extends Method>(method: M, ...args: Args<M>) => Promise<Result<M>>;

/**
 * Calls whose failure the screen shows in place, so they raise no "Something went wrong" toast:
 * a picture in an answer whose file an agent has since deleted shows a placeholder, not an error.
 * The same for the preview of a picture on another computer: the chat then asks that computer itself, and shows the placeholder.
 * A Plastic folder's branches, before it is added and after (B2-81): with the server out of reach the row adds it on its
 * current branch, and a branch picker lists the one it knows.
 * A move onto a Dev Drive that is refused says why in its sheet.
 * Claude's own dictation: when it can't, the computer's model writes it down, and dictation says so itself.
 * A talk shortcut's own prompt: the pill says when it failed.
 * A file's text, read ahead under the pointer (an agent may have deleted it since it was listed), and the folders and
 * outputs a page reads again every few seconds: each says so where the file would show, or keeps what it had.
 * What a page reads by itself, over and over, while you look at a chat: a toast each time would never end.
 */
const QUIET_METHODS: ReadonlySet<Method> = new Set<Method>(['files.version', 'files.localImage', 'files.readImageFile', 'files.readRange', 'files.listLocal', 'assistant.scratch', 'sharing.scratch', 'claudeCode.outputs', 'claudeCode.output', 'claudeCode.taskOutput', 'machines.download.preview', 'projects.plasticBranches', 'projects.moveToDevDrive', 'agent.steps', 'workspaces.scratch', 'workbench.setupLog', 'workbench.prConversation', 'workbench.excerpt', 'preview.open', 'voice.claudeWarm', 'voice.claudeStart', 'voice.claudeWords', 'voice.claudeStop', 'voice.claudeCancel', 'voice.shapeWarm', 'voice.shape', 'voice.shapeCancel']);

/** Whether a failed call should say so in a toast (the screen shows the rest itself). */
export const toastsFailure = (method: Method): boolean => !QUIET_METHODS.has(method);

/** What the toast of a failed call says: a file that's gone in plain words, never the system's error and its path. */
export const failureWords = (err: unknown): string => (isFileGone(err) ? FILE_GONE : `Something went wrong: ${err instanceof Error ? err.message : String(err)}`.slice(0, 200));

/** Build the grouped API over a call function (calls are made lazily by name). */
export function apiProxy(call: (method: Method, args: readonly unknown[]) => Promise<unknown>): ApiProxy {
  const groups = new Map<string, Record<string, unknown>>();
  return new Proxy({} as ApiProxy, {
    get: (_target, group) => {
      if (typeof group !== 'string') return undefined;
      let methods = groups.get(group);
      if (!methods) {
        methods = new Proxy({} as Record<string, unknown>, {
          get: (_t, name) => (typeof name === 'string' ? (...args: unknown[]) => call(`${group}.${name}` as Method, args) : undefined),
        });
        groups.set(group, methods);
      }
      return methods;
    },
  });
}
