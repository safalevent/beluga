import type { TinyAsrSaid } from '../../../../src/shared/tinyasr-engine';

/** What the app and TinyASR's page (page-main.ts) say to each other. */
export interface PageAsk {
  readonly id: number;
  /** The model's files, by what each is for, as names beside the page. */
  readonly files: Readonly<Record<string, string>>;
  readonly language: string;
  readonly hint?: string;
  /** 16 kHz mono 16-bit, base64. None: only load what the language needs. */
  readonly pcm?: string;
}
export type PageAnswer = { readonly ready: true } | { readonly id: number; readonly said: TinyAsrSaid } | { readonly id: number; readonly loaded: true } | { readonly id: number; readonly error: string; /** It can't go on: the next phrase needs a new page. */ readonly fatal?: boolean };
