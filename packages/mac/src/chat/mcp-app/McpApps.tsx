import { memo } from 'react';
import type { LogItem } from '@beluga/core/store.js';
import { mayHaveApps } from '@beluga/shared/mcp-apps.js';
import { cardsOf } from '@beluga/shared/joined-turns.js';
import { useApp } from '../../lib/beluga.js';
import { useAgentSteps } from '../steps/use-steps.js';
import { AppFrame } from './AppFrame.js';

type AgentItem = Extract<LogItem, { type: 'agent' }>;

/**
 * The MCP Apps of a Claude card: each step of a tool with an
 * app draws the server's page here, under the steps, so it stays in sight when they fold away.
 * Only your own Claude's work has them (a Claude Code without MCP Apps records none).
 */
export function McpApps({ item, running }: { item: AgentItem; running: boolean }) {
  const mine = useApp((st) => st.selfId === item.owner);
  // A card with no MCP step reads nothing more: its steps are polled once already (AgentSteps).
  if (!mine || !mayHaveApps(item.steps)) return null;
  // Each run of a joined turn keeps its own steps (shared/joined-turns.ts); only the last one can be going on.
  const cards = cardsOf(item);
  return cards.map((c, i) => (mayHaveApps(c.steps) ? <AppList key={c.id} item={c} running={running && i === cards.length - 1} /> : null));
}

const AppList = memo(function AppList({ item, running }: { item: AgentItem; running: boolean }) {
  const change = `${item.status}:${item.steps.length}:${item.steps.at(-1) ?? ''}`;
  const { steps } = useAgentSteps(item.channel, item.id, running, change);
  const apps = (steps ?? []).filter((x) => x.hasApp);
  if (!apps.length) return null;
  return (
    <>
      {/* Only plain values: a frame isn't drawn again while its own step stays as it was. */}
      {apps.map((x) => (
        <AppFrame key={x.id} channel={item.channel} itemId={item.id} stepId={x.id} tool={toolName(x.tool)} done={x.status !== 'running'} waits={x.appWaits} />
      ))}
    </>
  );
});

/** The tool's own name, of Claude Code's `mcp__<server>__<tool>`. */
const toolName = (name = ''): string => name.replace(/^mcp__.+?__/, '');
