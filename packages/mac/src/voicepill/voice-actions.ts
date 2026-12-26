/**
 * Your own talk shortcuts (BLG-1836): each has its keys, and a prompt a small model runs on what you
 * said, on the computer you pick; its answer goes where you're typing. Kept on this computer
 * (UiPrefs.voiceActions). No window here, so it's tested on its own.
 */

export interface VoiceAction {
  readonly id: string;
  readonly name: string;
  /** Its keys, as an accelerator ('Alt+CommandOrControl+T'; '' : none yet). */
  readonly shortcut: string;
  readonly prompt: string;
  /** The agent and model that run the prompt. */
  readonly agent: { readonly runtime: string; readonly model?: string };
  /** The computer they run on, by its id ('' : this one). */
  readonly machine: string;
  /** The language you speak in it ('auto': any; '' : as in the rest of Settings › Voice). */
  readonly language: string;
}

export const MAX_ACTIONS = 12;
export const NAME_MAX = 40;
export const PROMPT_MAX = 4000;
const HAIKU = { runtime: 'claude', model: 'haiku' } as const;

type Start = Pick<VoiceAction, 'name' | 'prompt' | 'language'> & { readonly blurb: string };
/** What a new one can start from. */
export const ACTION_STARTS: readonly Start[] = [
  { name: 'Translate to English', blurb: 'Speak any language, paste English', language: 'auto', prompt: 'Translate what I said into natural English. If it is English already, only fix its mistakes.' },
  { name: 'Clean up', blurb: 'No “um”, no false starts', language: '', prompt: 'Clean up what I said: remove filler words, false starts and repeats, and fix grammar and punctuation. Keep my meaning, my tone and the language I spoke.' },
  { name: 'Write an email', blurb: 'From a few spoken thoughts', language: '', prompt: 'Turn what I said into a short, friendly email in the language I spoke. Start with a greeting. Do not make up facts or names.' },
  { name: 'Bullet points', blurb: 'What you said, as a list', language: '', prompt: 'Turn what I said into a short list of bullet points, each starting with "- ". Keep the language I spoke.' },
];

export function newAction(id: string, from?: Start): VoiceAction {
  return { id, name: from?.name ?? 'New shortcut', shortcut: '', prompt: from?.prompt ?? '', agent: HAIKU, machine: '', language: from?.language ?? '' };
}

const text = (v: unknown, max: number): string => (typeof v === 'string' ? v.slice(0, max) : '');

/** The saved ones, made whole; one without an id is dropped. */
export function voiceActionsOf(saved: unknown): readonly VoiceAction[] {
  if (!Array.isArray(saved)) return [];
  const seen = new Set<string>();
  return saved.slice(0, MAX_ACTIONS).flatMap((raw: unknown): VoiceAction[] => {
    const a = (raw && typeof raw === 'object' ? raw : {}) as Partial<Record<keyof VoiceAction, unknown>>;
    const id = text(a.id, 40);
    if (!id || seen.has(id)) return [];
    seen.add(id);
    const g = (a.agent && typeof a.agent === 'object' ? a.agent : {}) as { runtime?: unknown; model?: unknown };
    const agent = typeof g.runtime === 'string' && g.runtime ? { runtime: g.runtime, ...(typeof g.model === 'string' && g.model ? { model: g.model } : {}) } : HAIKU;
    return [{ id, name: text(a.name, NAME_MAX), shortcut: text(a.shortcut, 80), prompt: text(a.prompt, PROMPT_MAX), agent, machine: text(a.machine, 200), language: text(a.language, 8) }];
  });
}

/** It can run: it has keys and a prompt. */
export const actionReady = (a: VoiceAction): boolean => Boolean(a.shortcut && a.prompt.trim());
