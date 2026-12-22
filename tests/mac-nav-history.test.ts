import { describe, expect, it } from 'vitest';
import type { View } from '../src/core/store.js';
import { EMPTY_HISTORY, HISTORY_LIMIT, type NavEntry, type NavHistory, type PanelSnapshot, canGoBack, goBack, goForward, pageKey, prune, visit } from '../packages/mac/src/lib/nav-history.js';

/** Back and forward between pages (Mac): a browser's history, with each page's panels kept. */

const PANELS: PanelSnapshot = { sidebar: true, inspector: true, bottomOpen: true, drawer: false, shown: ['terminal', 'info'] };
const ws = (id: string): View => ({ kind: 'workspace', id, tab: 'chat' });
const at = (view: View, panels: Partial<PanelSnapshot> = {}): NavEntry => ({ view, panels: { ...PANELS, ...panels } });
const overview: View = { kind: 'overview' };
const tasks: View = { kind: 'tasks' };
const search: View = { kind: 'search' };
const alive = (): boolean => true;
const kinds = (list: readonly NavEntry[]): string[] => list.map((e) => pageKey(e.view));

/** Visit each in turn from an empty history. */
const walk = (...entries: NavEntry[]): NavHistory => entries.reduce(visit, EMPTY_HISTORY);

describe('going somewhere', () => {
  it('a new page puts the one you left (and its panels) on the back stack', () => {
    const h = visit(visit(EMPTY_HISTORY, at(overview, { shown: ['scratch'] })), at(tasks));
    expect(kinds(h.back)).toEqual([pageKey(overview)]);
    expect(h.back[0]!.panels.shown).toEqual(['scratch']);
    expect(h.current?.view).toEqual(tasks);
    expect(canGoBack(h, alive)).toBe(true);
  });

  it('the page you are already on is not pushed again, but its latest view and panels are kept', () => {
    const h = walk(at(overview), at(ws('w1')));
    const again = visit(h, at({ kind: 'workspace', id: 'w1', tab: 'files' }, { inspector: false }));
    expect(again.back).toHaveLength(1);
    expect(again.current?.panels.inspector).toBe(false);
    expect(again.current?.view).toEqual({ kind: 'workspace', id: 'w1', tab: 'files' });
  });

  it('a new page clears forward', () => {
    const h = walk(at(overview), at(tasks), at(search));
    const back = goBack(h, alive).history;
    expect(back.forward).toHaveLength(1);
    const next = visit(back, at(ws('w1')));
    expect(next.forward).toEqual([]);
    expect(kinds(next.back)).toEqual([pageKey(overview), pageKey(tasks)]);
  });

  it('keeps at most HISTORY_LIMIT pages to go back to, dropping the oldest', () => {
    let h = EMPTY_HISTORY;
    for (let i = 0; i < HISTORY_LIMIT + 20; i++) h = visit(h, at(ws(`w${i}`)));
    expect(h.back).toHaveLength(HISTORY_LIMIT);
    // 70 visits leave w0…w68 behind: the newest 50 are w19…w68.
    expect(h.back[0]!.view).toEqual(ws('w19'));
    expect(h.back[HISTORY_LIMIT - 1]!.view).toEqual(ws(`w${HISTORY_LIMIT + 18}`));
    expect(h.current?.view).toEqual(ws(`w${HISTORY_LIMIT + 19}`));
  });
});

describe('back and forward', () => {
  it('back goes to the page before, and forward returns', () => {
    const h = walk(at(overview), at(tasks), at(search));
    const b = goBack(h, alive);
    expect(b.to?.view).toEqual(tasks);
    expect(b.history.current?.view).toEqual(tasks);
    expect(kinds(b.history.back)).toEqual([pageKey(overview)]);
    expect(kinds(b.history.forward)).toEqual([pageKey(search)]);
    const f = goForward(b.history, alive);
    expect(f.to?.view).toEqual(search);
    expect(kinds(f.history.back)).toEqual([pageKey(overview), pageKey(tasks)]);
    expect(f.history.forward).toEqual([]);
  });

  it('a page’s panels are what it had when you left it, and come back with it', () => {
    const h = walk(at(overview, { sidebar: false, shown: ['scratch'] }), at(ws('w1'), { inspector: true, shown: ['info'] }));
    const b = goBack(h, alive, { ...PANELS, inspector: false, shown: ['files'], drawer: true });
    expect(b.to?.panels).toMatchObject({ sidebar: false, shown: ['scratch'] });
    // What w1 had when you left it (not what it had when you first came).
    expect(b.history.forward[0]!.panels).toMatchObject({ inspector: false, shown: ['files'], drawer: true });
    const f = goForward(b.history, alive, { ...PANELS, sidebar: true, shown: ['background'] });
    expect(f.to?.panels).toMatchObject({ inspector: false, shown: ['files'], drawer: true });
    expect(f.history.back[0]!.panels).toMatchObject({ sidebar: true, shown: ['background'] });
  });
});

describe('pages that are gone', () => {
  const gone = (id: string) => (view: View) => !(view.kind === 'workspace' && view.id === id);

  it('back skips a page that is gone, and forgets it', () => {
    const h = walk(at(overview), at(ws('dead')), at(tasks));
    const b = goBack(h, gone('dead'));
    expect(b.to?.view).toEqual(overview);
    expect(b.history.back).toEqual([]);
    expect(kinds(b.history.forward)).toEqual([pageKey(tasks)]);
  });

  it('prune drops gone pages and the repeats they leave, and keeps history the same when nothing is gone', () => {
    const h = walk(at(overview), at(tasks), at(ws('dead')), at(tasks), at(search));
    const p = prune(h, gone('dead'));
    expect(kinds(p.back)).toEqual([pageKey(overview), pageKey(tasks)]);
    expect(prune(p, alive)).toBe(p);
    expect(prune(EMPTY_HISTORY, alive)).toBe(EMPTY_HISTORY);
  });
});
