import { useState } from 'react';
import { DASHBOARD_RECIPES, type DashboardRecipe, type RecipeTile } from '@beluga/core/sentinel/dashboard-recipes.js';
import { DEFAULT_WIDTH, layoutTiles } from '@beluga/core/sentinel/dashboard-model.js';
import { RECIPES } from '@beluga/core/sentinel/recipes.js';
import { botOf } from '@beluga/core/sentinel/bot.js';
import { FormSheet } from '../../components/FormSheet.js';
import { useActions } from '../../lib/actions.js';
import { useApi } from '../../lib/beluga.js';
import { useDark } from '../../lib/use-dark.js';
import { CreatureFace, coatStyle } from '../bot/Creature.js';
import { useSentinelActions, useSentinelState } from '../use-sentinel.js';
import { openGallery } from './gallery.js';
import s from './new-dashboard.module.css';

/**
 * A new dashboard: a ready one, drawn small as it will be, or an empty one to fill yourself. Who
 * fills a ready one comes with it: the sentinels of yours that do the job already, and new ones,
 * asleep until you turn them on.
 */
export function NewDashboardSheet({ close }: { close: () => void }) {
  const api = useApi();
  const a = useSentinelActions();
  const actions = useActions();
  const state = useSentinelState();
  const [busy, setBusy] = useState(false);
  const make = async (r?: DashboardRecipe): Promise<void> => {
    if (busy) return;
    setBusy(true);
    const names = new Set((state.dashboards ?? []).map((d) => d.name));
    const wanted = r?.name ?? 'My Dashboard';
    const name = Array.from({ length: 40 }, (_, i) => (i ? `${wanted} ${i + 1}` : wanted)).find((x) => !names.has(x)) ?? wanted;
    const d = await a.act(() => (r ? api.dashboard.create(name, r.id) : api.dashboard.create(name)));
    setBusy(false);
    if (!d) return;
    close();
    actions.run({ type: 'view', view: { kind: 'dashboard', id: d.id } });
    if (!r) openGallery(d.id);
  };
  return (
    <FormSheet title="New Dashboard" icon="gauge" intro="Pick one to start from. Everything on it can be moved, changed or taken off." submitLabel="Start with an Empty One" canSubmit={!busy} width={720} onCancel={close} onSubmit={() => void make()}>
      <div className={s.all} role="list" aria-label="Ready dashboards">
        {DASHBOARD_RECIPES.map((r) => (
          <button key={r.id} type="button" role="listitem" className={s.one} disabled={busy} data-dashboard-recipe={r.id} onClick={() => void make(r)}>
            <Mini recipe={r} />
            <span className={s.words}>
              <strong>{r.name}</strong>
              <span>{r.line}</span>
              <Who recipe={r} />
            </span>
          </button>
        ))}
      </div>
    </FormSheet>
  );
}

/** Who fills it: yours by their faces, and how many new ones come. */
function Who({ recipe }: { recipe: DashboardRecipe }) {
  const state = useSentinelState();
  const needs = [...new Set(recipe.tiles.flatMap((t) => t.of ?? []))];
  const mine = needs.flatMap((id) => state.items.find((x) => x.recipe === id && !x.askedBy) ?? []);
  const fresh = needs.filter((id) => !mine.some((x) => x.recipe === id));
  return (
    <small className={s.who}>
      {mine.map((x) => (
        <CreatureFace key={x.id} bot={botOf(x)} mood="idle" size={20} />
      ))}
      {fresh.length ? <span>{mine.length ? 'and ' : ''}{fresh.length === 1 ? `a new one for “${RECIPES.find((x) => x.id === fresh[0])?.name}”` : `${fresh.length} new ones`}, asleep</span> : <span>{mine.length === 1 ? 'fills it' : 'fill it'} already</span>}
    </small>
  );
}

/** The board, small: each tile where it will be, as its kind looks. */
function Mini({ recipe }: { recipe: DashboardRecipe }) {
  const dark = useDark();
  const tiles = recipe.tiles.map((t, i) => ({ ...t, id: String(i), width: t.width ?? DEFAULT_WIDTH[t.kind] }));
  const places = layoutTiles(tiles);
  return (
    <span className={s.mini} style={coatStyle(recipe.tint, dark)} aria-hidden="true">
      {tiles.map((t) => {
        const p = places.get(t.id)!;
        return (
          <i key={t.id} style={{ gridColumn: `${p.col + 1} / span ${p.w}`, gridRow: `${p.row + 1} / span ${p.h}` }}>
            <Look kind={t.kind} />
          </i>
        );
      })}
    </span>
  );
}

function Look({ kind }: { kind: RecipeTile['kind'] }) {
  if (kind === 'goal' || kind === 'share')
    return (
      <svg viewBox="0 0 20 20">
        <circle cx="10" cy="10" r="7" fill="none" strokeWidth="3.4" className={s.soft} />
        <circle cx="10" cy="10" r="7" fill="none" strokeWidth="3.4" pathLength={100} strokeDasharray="68 100" strokeLinecap="round" transform="rotate(-90 10 10)" className={s.line} />
      </svg>
    );
  if (kind === 'series')
    return (
      <svg viewBox="0 0 60 20" preserveAspectRatio="none" className={s.wide}>
        <path d="M0 15C10 15 12 8 22 9S36 14 44 7 56 4 60 4V20H0Z" className={s.fill} />
        <path d="M0 15C10 15 12 8 22 9S36 14 44 7 56 4 60 4" fill="none" strokeWidth="1.6" vectorEffect="non-scaling-stroke" className={s.line} />
      </svg>
    );
  if (kind === 'days') return <span className={s.dots}>{Array.from({ length: 30 }, (_, i) => <b key={i} data-much={(i * 7) % 4} />)}</span>;
  if (kind === 'status' || kind === 'next' || kind === 'rank') return <span className={s.lines}>{[0.9, 0.66, 0.78].map((w) => <b key={w} style={{ width: `${w * 100}%` }} />)}</span>;
  if (kind === 'says')
    return (
      <span className={s.talk}>
        <b />
        <span />
      </span>
    );
  return (
    <span className={s.number}>
      <b />
      <span />
    </span>
  );
}
