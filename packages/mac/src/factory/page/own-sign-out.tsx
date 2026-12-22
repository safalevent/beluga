import type { Runner } from '@beluga/shared/factory.js';

/**
 * One of the factory's own runners in words (admins' Models list). Signing its own accounts in and
 * out is in Accounts (accounts.tsx, BLG-1647), not here.
 */

const AGENT_LABELS = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' } as const;

/** One runner's line: a subscription says whether it's signed in, and as whom. */
export function runnerLine(r: Runner): string {
  switch (r.kind) {
    case 'local':
      return `${r.model} · ${r.endpoint}`;
    case 'key':
      return `${AGENT_LABELS[r.agent]} with a key`;
    case 'github':
      return 'Clones and pushes';
    case 'subscription':
      if (r.signedIn === false) return `${AGENT_LABELS[r.agent]} · Not signed in`;
      return r.account ? `${AGENT_LABELS[r.agent]} · Signed in as ${r.account}` : `${AGENT_LABELS[r.agent]} subscription`;
  }
}
