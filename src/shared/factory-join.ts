import type { FactoryAgent, FactoryView, Runner } from './factory.js';

/**
 * The member's half of getting in (BLG-1665): after Join, the sheet goes on. It waits for an admin
 * when the factory asks one (joining again by itself until they let you in), says what you can use
 * there and which account a run uses, then offers Start Something on the factory. Pure: the words
 * and the decisions; JoinFactory.tsx draws them.
 */

/** How often the sheet asks again while an admin hasn't let you in yet. */
export const APPROVAL_POLL_MS = 6_000;

/**
 * Whether Join's answer says an admin lets you in first (factory.join answers this in words, as
 * src/factory/service.ts does: "You asked to join <name>. An admin there lets you in…"), and the factory's name.
 */
export function waitingFor(error: string): { readonly name: string } | undefined {
  const m = /^You asked to join (.+?)\. An admin there lets you in/.exec(error.trim());
  return m ? { name: m[1]! } : undefined;
}

const AGENT_WORDS: Readonly<Record<FactoryAgent, string>> = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' };

/** One thing you can run work with there, in words. */
export function runnerWords(r: Runner): string | undefined {
  switch (r.kind) {
    case 'subscription':
      return `${AGENT_WORDS[r.agent]}, on ${r.label}${r.signedIn === false ? ' (not signed in yet)' : ''}`;
    case 'key':
      return `${AGENT_WORDS[r.agent]}, with ${r.label}`;
    case 'local':
      return `${r.model}, a local model`;
    case 'github':
      return undefined;
  }
}

export interface UseThere {
  /** The models and agents the factory itself has, one line each. */
  readonly models: readonly string[];
  /** Which account a run you start there uses, in one line. */
  readonly account: string;
  /** Whether you can start work there now. */
  readonly ready: boolean;
}

/** What you can use on a factory you just joined, and which account your runs use. */
export function usableThere(f: Pick<FactoryView, 'name' | 'runners' | 'you'>): UseThere {
  const models = f.runners.map(runnerWords).filter((w): w is string => Boolean(w));
  const mine = f.you.signIns.map((a) => AGENT_WORDS[a]);
  const own = f.runners.some((r) => (r.kind === 'subscription' && r.signedIn !== false) || r.kind === 'key' || r.kind === 'local');
  const account = mine.length
    ? `Work you start there runs with your own sign-in there (${mine.join(', ')}).`
    : own
      ? `Work you start there runs with ${f.name}’s own account until you sign in there yourself.`
      : `Sign in below so work you start on ${f.name} has an agent to run it.`;
  return { models, account, ready: mine.length > 0 || own };
}

/** What the phone's Join a Factory reads of the factory it joined (BLG-1682): no items, members or paths. */
export interface PhoneJoined {
  readonly id: string;
  readonly name: string;
  readonly online: boolean;
  /** usableThere's lines. */
  readonly models: readonly string[];
  readonly account: string;
  readonly ready: boolean;
}

/** factory.join's answer as the phone gets it. */
export function phoneJoined(f: Pick<FactoryView, 'id' | 'name' | 'online' | 'runners' | 'you'>): PhoneJoined {
  const there = usableThere({ name: f.name, runners: f.runners, you: f.you });
  return { id: f.id, name: f.name, online: f.online, models: there.models, account: there.account, ready: there.ready };
}
