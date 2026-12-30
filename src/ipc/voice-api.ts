import { z } from 'zod';
import { CLAUDE_VOICE_LANGUAGES } from '../shared/claude-voice.js';

/**
 * Speaking instead of typing in the Mac app (BLG-144): the window records, and the daemon writes it
 * down on this computer (core/voice.ts, one model loaded for the phone too).
 * Browser-safe: zod only.
 */

/** About two minutes of 16 kHz mono 16-bit WAV, as base64. */
const MAX_WAV_B64 = 5_200_000;

export const VOICE_API = {
  // The computer's voice model, here or coming → VoiceMacView.
  'voice.models': { args: z.tuple([]) },
  // Get it now (it comes in the background), or load it when it's here → VoiceMacView.
  'voice.prepare': { args: z.tuple([]) },
  // The words in a recording (a 16 kHz mono WAV, base64; written to a temporary file, deleted once
  // written down; `hint`: with 'auto', the language to take when it's too short to tell) → TranscriptView. A model that isn't here yet starts coming, and this says how far.
  // How busy this Mac is for writing down (BLG-718): its CPU load per core, its cores, whether it's on
  // battery or in Low Power Mode. A call decides with it who writes down whose words.
  'voice.load': { args: z.tuple([]) },
  'voice.transcribe': { args: z.tuple([z.string().min(1).max(MAX_WAV_B64), z.object({ language: z.string().regex(/^(auto|[a-z]{2,3})$/), hint: z.string().regex(/^[a-z]{2,3}$/).optional() }).strict()]) },
  // A talk shortcut with a prompt of its own (src/agent/voice-shape.ts): open its model as you begin to speak → { id }.
  'voice.shapeWarm': { args: z.tuple([z.object({ prompt: z.string().trim().min(1).max(4000), runtime: z.string().min(1).max(40), model: z.string().min(1).max(200).optional() }).strict()]) },
  // What you said → { text }: what the model made of it.
  'voice.shape': { args: z.tuple([z.string().max(40), z.string().trim().min(1).max(60_000)]) },
  // Thrown away.
  'voice.shapeCancel': { args: z.tuple([z.string().max(40)]) },
  // Claude Code's own dictation (src/agent/claude-voice.ts), on the computer whose microphone it is:
  // whether it can → { available, why? }.
  'voice.claude': { args: z.tuple([]) },
  // The languages this computer is set up for, and its keyboards' → ['en', 'tr'] (a window knows only the display language).
  'voice.languages': { args: z.tuple([]) },
  // Have one opened and ready, not listening (asked again now and then to keep it).
  'voice.claudeWarm': { args: z.tuple([z.enum(CLAUDE_VOICE_LANGUAGES)]) },
  // Listening from when it answers → { id }. It fails when it can't: the computer's own model does it then.
  'voice.claudeStart': { args: z.tuple([z.enum(CLAUDE_VOICE_LANGUAGES)]) },
  // The words so far → { text, listening }. Asked a few times a second: when nobody asks, it stops listening.
  'voice.claudeWords': { args: z.tuple([z.string().max(40)]) },
  // Stop → { text, why? }: all the words ('' when it gave none, and why: claude-voice.ts ClaudeVoiceTrouble).
  'voice.claudeStop': { args: z.tuple([z.string().max(40)]) },
  // Throw it away, also one still starting.
  'voice.claudeCancel': { args: z.tuple([]) },
} as const;
