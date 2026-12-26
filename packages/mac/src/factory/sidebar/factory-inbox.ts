// Relative, not @beluga: the root's tests and typecheck read this file too.
import type { ChatCategory } from '../../../../../src/core/triage/model.js';
import type { CategoryPlace, Signal } from '../../layout/attention-model.js';
import { type RemoteNode, rowKey, signalWith } from '../../machines/remote-nesting.js';
import { whereLine } from '../../machines/remote-work.js';
import { t } from '../../i18n/index.js';
import type { FactoryGroup } from './factory-groups.js';

/**
 * Your chats and worktrees on the factories you're in, for the sidebar's categories (Inbox, Working,
 * Later, Settled), as plain data: yours, and other members' that let you in, each by your own record
 * there. The rest stay under Factories. No DOM
 * (tests/factory-sidebar-model.test.ts).
 */

export interface FactoryInboxRow extends CategoryPlace {
  readonly key: string;
  readonly node: RemoteNode;
  readonly signal: Signal;
}

/**
 * Its category: what the factory says, with what the row shows now. A worktree under it at work is its
 * work, and one that works no more (or is offline) isn't Working. None said (its screen isn't open yet): by its signal alone.
 */
export function factoryCategory(place: CategoryPlace | undefined, signal: Signal): ChatCategory {
  if (place && (place.category === 'snoozed' || place.category === 'settled')) return place.category;
  if (place?.handRaised || signal.level === 'needs') return 'active';
  return signal.working ? 'working' : 'active';
}

export function factoryInboxRows(groups: readonly FactoryGroup[], signalOf: (row: RemoteNode['row']) => Signal): FactoryInboxRow[] {
  return groups.flatMap((g) =>
    [...g.mine, ...g.letIn].map((node) => {
      const { place } = node.row.item;
      const signal = signalWith(node, true, signalOf);
      return { key: rowKey(node.row), node, signal, category: factoryCategory(place, signal), handRaised: place?.handRaised ?? signal.level === 'needs', sortAt: place?.sortAt ?? 0 };
    }),
  );
}

/**
 * The row's second line, as your own chats' have: where it lives, and what happened last there.
 * Offline, when the factory was last seen instead: what it was doing then may be over. No words yet (its
 * screen isn't open): what the row waits on, else only where it lives.
 */
export function factorySecondLine({ node, signal }: Pick<FactoryInboxRow, 'node' | 'signal'>, now = Date.now()): { readonly where: string; readonly line: string } {
  const { item, offline } = node.row;
  return { where: item.projectId === 'chats' ? 'Chats' : item.project, line: offline ? t(whereLine(node.row, now)) : (item.line ?? t(signal.tip)) };
}

/** `rows` with `more` put among them by `order`. `rows` keep the order they came in: one held in place while you're in it doesn't move. */
export function withFactoryRows<T>(rows: readonly T[], more: readonly T[], order: (a: T, b: T) => number): readonly T[] {
  if (!more.length) return rows;
  return [...more].sort(order).reduceRight<readonly T[]>((out, row) => {
    const at = out.findIndex((r) => order(row, r) < 0);
    return at < 0 ? [...out, row] : [...out.slice(0, at), row, ...out.slice(at)];
  }, rows);
}
