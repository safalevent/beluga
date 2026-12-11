import path from 'node:path';
import { type SecretKind, secretLabel } from './gateway/model.js';
import { secretKindOf } from './shares.js';

/** What a secret's approval card and its notification say: what your agent wants, and what that file is, in plain words. */
export interface SecretAsk {
  /** "Your agent wants to read your private SSH key id_ed25519". */
  readonly title: string;
  /** One or two short sentences: what the file is for, and what saying yes means. */
  readonly why: string;
}

/** What each kind of secret lets someone do, said once for every ask. */
const WHAT_IT_HOLDS: Readonly<Record<SecretKind, string>> = {
  'ssh-key': 'It lets anyone who has it sign in to your servers and GitHub as you.',
  dotenv: "It holds this project's passwords and keys.",
  cloud: 'It holds your login to a cloud account. With it, someone can use that account and spend money as you.',
  token: 'It holds a login token. With it, someone can act as you on that service.',
  secret: 'It can hold a password or a private key.',
};

/** Your own agent's file tool on a credential file (agent/policy.ts credentialFileOf): asked once, never Always. */
export function credentialFileAsk(file: string, change: boolean, project?: string): SecretAsk {
  const kind = secretKindOf(file) ?? 'secret';
  const where = project ? ` in ${project}` : '';
  const verb = change ? 'change' : 'read';
  return {
    title: `Your agent wants to ${verb} ${secretLabel(kind, path.basename(file))}${where}`,
    why: `${WHAT_IT_HOLDS[kind]} ${change ? 'Your agent would change it.' : 'Your agent would see what is in it.'} Allow only if you asked for this. Beluga asks again next time.`,
  };
}

/** Your own agent's command that names a credential file or store: `name` is the name Beluga found in it. */
export function credentialCommandAsk(name: string | undefined, project?: string): SecretAsk {
  const where = project ? ` in ${project}` : '';
  return {
    title: `Your agent wants to run a command that names a credential file${name ? `: “${name}”` : ''}${where}`,
    why:
      'That name is a file that can hold a login or a private key. If the command reads it, your agent sees what is in it. ' +
      'A search can also name it only as words to look for. Then nothing secret is read.',
  };
}

/** Your own agent's .env file, or a command that reads one. */
export function dotenvAsk(what: string, verb: string, project?: string): SecretAsk {
  return {
    title: `Your agent wants to ${verb} ${what}${project ? ` in ${project}` : ''}`,
    why: `${WHAT_IT_HOLDS.dotenv} Your agent sees the values it reads. Allow only if it needs them for what you asked.`,
  };
}
