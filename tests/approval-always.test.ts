import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { alwaysChoices } from '../src/core/approval-choices.js';
import { needsYou } from '../src/companion/needs-you.js';
import { type Approval, Store, initialState } from '../src/core/store.js';

/**
 * B2-137: every place that answers an approval offers the same Always, drawn from the approval
 * itself, and no approval text the engine makes explains what Always means.
 */

const mac = (...parts: string[]): string => readFileSync(path.join('packages', 'mac', 'src', ...parts), 'utf8');
const approval = (extra: Partial<Approval>): Approval => ({ id: 'a1', kind: 'tool', title: 'b137 wants to use archive_worktree', detail: '', ...extra });
const phoneAlways = (a: Approval): unknown[][] => {
  const store = new Store(initialState('room'));
  store.dispatch({ type: 'approval_add', approval: a });
  return needsYou(store.getState())
    .find((n) => n.id === `approval:${a.id}`)!
    .actions.filter((x) => x.tone === 'plain')
    .map((x) => [x.label, x.args[0]]);
};

describe('an approval’s Always', () => {
  it('is offered from the approval: for its project when it has one', () => {
    expect(alwaysChoices(approval({ project: 'beluga-mcp-lab' }))).toEqual([{ answer: 'always', label: 'Always allow for beluga-mcp-lab' }]);
    expect(alwaysChoices(approval({}))).toEqual([{ answer: 'always', label: 'Always allow' }]);
  });

  it('is not offered on a once card, a secret asked once, or a chain (only your agent’s Chrome in a project keeps its Always)', () => {
    expect(alwaysChoices(approval({ once: true, project: 'shop' }))).toEqual([{ answer: 'project', label: 'Always allow for shop' }]);
    expect(alwaysChoices(approval({ kind: 'request', once: true, project: 'p' }))).toEqual([]);
    expect(alwaysChoices(approval({ once: true }))).toEqual([]);
    expect(alwaysChoices(approval({ kind: 'secret', once: true, project: 'p' }))).toEqual([]);
    expect(alwaysChoices(approval({ kind: 'chain', once: true }))).toEqual([]);
  });

  it('the first card, its other rows and the Inspector’s Needs you rows all draw their buttons from the one shared piece', () => {
    const attention = mac('chat', 'Attention.tsx');
    const inspector = mac('layout', 'Inspector.tsx');
    expect(mac('chat', 'ApprovalActions.tsx')).toContain('alwaysChoices(a)');
    expect(attention).toContain('<ApprovalActions approval={first}');
    expect(attention).toMatch(/aria-label="Also waiting for you">[\s\S]*<ApprovalActions approval={a}/);
    expect(inspector).toMatch(/title="Needs you">[\s\S]*<ApprovalActions approval={a}/);
    // No place answers an approval with its own buttons beside it.
    for (const src of [attention, inspector]) expect(src).not.toContain('answerApproval(');
  });

  it('the phone offers the same Always, and none on a once card', () => {
    expect(phoneAlways(approval({ project: 'beluga-mcp-lab' }))).toEqual([['Always allow for beluga-mcp-lab', 'always']]);
    expect(phoneAlways(approval({ once: true }))).toEqual([]);
  });

  it('no approval text the engine makes explains Always', () => {
    const found: string[] = [];
    const walk = (dir: string): void => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (/\.tsx?$/.test(e.name) && /\(Always:|\bAlways = /.test(readFileSync(p, 'utf8'))) found.push(p);
      }
    };
    walk('src');
    expect(found).toEqual([]);
  });
});
