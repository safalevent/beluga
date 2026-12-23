import { claudeVoiceLanguage } from '@beluga/shared/claude-voice.js';

/** Whether Claude Code's dictation can run on this computer, and why not (src/agent/claude-voice.ts). */
export interface ClaudeVoiceStatus {
  readonly available: boolean;
  readonly why?: string;
}

/** Why Claude, picked, isn't writing it down. */
export function claudeCant(status: ClaudeVoiceStatus | undefined, its: { readonly language: string; readonly locale: string }): string {
  if (!claudeVoiceLanguage(its.language, its.locale)) return 'Claude doesn’t know that language.';
  if (!status) return 'Looking for Claude Code…';
  if (status.why === 'signed_out') return 'Claude Code isn’t signed in.';
  if (status.why === 'not_subscription') return 'Claude Code’s dictation needs a claude.ai sign-in, not an API key.';
  if (status.why === 'old') return 'This Claude Code is too old for dictation.';
  if (status.why === 'failed') return 'Claude Code couldn’t listen a moment ago.';
  return 'Claude Code can’t listen here.';
}
