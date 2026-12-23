import { memo } from 'react';
import { CLAUDE_CHANGED, RUN_STATE_INFO, type Sentinel, type SentinelState, lastRunOf, pausedWords } from '@beluga/core/sentinel/model.js';
import { Icon } from '../components/Icon.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { type ActionItem, ActionsContext, ActionsDropdown } from '../components/SpecMenu.js';
import { IconButton, Tip } from '../components/ui.js';
import { PlaceTag, useShareItem } from './place.js';
import { STEP_ICON, byState, dotsOf, iconOf, rowOf } from './sentinel-model.js';
import { projectsOf } from './step-parts.js';
import { type SentinelActions, sentinelMenu } from './use-sentinel.js';
import s from './list.module.css';

type Projects = ReadonlyArray<{ readonly id: string; readonly name: string; readonly origin?: string }>;

/** Every sentinel, a row each: what it does, what it found last, how its runs went, when it runs next. On ones first, then the paused. */
export function SentinelTable({ items, state, now, a, projects }: { items: readonly Sentinel[]; state: SentinelState; now: number; a: SentinelActions; projects: Projects }) {
  const sorted = byState(items);
  const groups = [
    { label: 'On', items: sorted.filter((x) => !x.paused) },
    { label: 'Paused', items: sorted.filter((x) => x.paused) },
  ].filter((g) => g.items.length);
  return (
    <div role="table" aria-label="Sentinels" className={s.table}>
      {groups.map((g, i) => (
        <div key={g.label} role="rowgroup" aria-label={g.label}>
          <div className={s.groupHead} aria-hidden="true">
            <span className={s.groupName}>
              {g.label} <i>{g.items.length}</i>
            </span>
            {i ? null : (
              <>
                <span>Found last</span>
                <span className={s.headDots}>Last runs</span>
                <span className={s.headNext}>Next</span>
              </>
            )}
          </div>
          <div className={s.group}>
            {g.items.map((x) => (
              <SentinelRow key={x.id} item={x} state={state} now={now} a={a} projects={projects} />
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}

/** Its pipeline as marks, in order: hover names each step. */
function Chain({ item }: { item: Sentinel }) {
  if (!item.steps.length) return null;
  return (
    <Tip label={item.steps.map((st, i) => `${i + 1}. ${st.name}`).join('   ')}>
      <span className={s.chain} aria-label={`Steps: ${item.steps.map((st) => st.name).join(', ')}`}>
        {item.steps.slice(0, 6).map((st) => (
          <Icon key={st.id} name={STEP_ICON[st.kind]} size={11} />
        ))}
        {item.steps.length > 6 ? <i>+{item.steps.length - 6}</i> : null}
      </span>
    </Tip>
  );
}

const SentinelRow = memo(function SentinelRow({ item, state, now, a, projects }: { item: Sentinel; state: SentinelState; now: number; a: SentinelActions; projects: Projects }) {
  // Every project it works in: a sentinel belongs to none.
  const works = projectsOf(item, projects).flatMap((id) => projects.find((p) => p.id === id) ?? []);
  const row = rowOf(state, item, now);
  const dots = dotsOf(state, item.id, now);
  const share = useShareItem();
  const menu = (): ActionItem[] => sentinelMenu(item, lastRunOf(state, item.id), a, share(item));
  const broken = item.pausedWhy && item.pausedWhy !== CLAUDE_CHANGED;
  const problem = broken ? pausedWords(item) : row.trouble ? `Can’t watch: ${row.trouble}` : undefined;
  const found = !row.last ? 'Hasn’t run yet' : row.live || row.last.state === 'done' || row.last.state === 'skipped' ? row.last.headline : `${row.last.label}: ${row.last.headline}`;
  return (
    <ActionsContext items={menu}>
      <div
        role="row"
        tabIndex={0}
        className={s.row}
        data-paused={item.paused || undefined}
        data-sentinel={item.id}
        onClick={() => a.open(item.id)}
        onKeyDown={(e) => e.key === 'Enter' && e.target === e.currentTarget && a.open(item.id)}
        aria-label={`${item.name}, ${row.sentence}${item.paused ? ', paused' : ''}`}
      >
        <span className={s.what}>
          <span className={s.badge} aria-hidden="true">
            <Icon name={iconOf(item.icon)} size={14} />
          </span>
          <span className={s.whatText}>
            <span className={s.name}>
              <strong>{item.name}</strong>
              {works.length ? (
                <span className={s.worksIn} title={`Works in ${works.map((p) => p.name).join(', ')}`}>
                  {works.slice(0, 3).map((p) => (
                    <ProjectIcon key={p.id} id={p.id} name={p.name} size={13} />
                  ))}
                </span>
              ) : null}
              <PlaceTag item={item} />
            </span>
            <span className={s.does}>
              <span className={s.when} title={row.sentence}>
                {row.sentence}
              </span>
              <Chain item={item} />
            </span>
          </span>
        </span>
        <span className={s.found} data-state={row.last?.state}>
          <span className={s.foundLine} title={row.last?.headline}>
            {problem ? <span className={s.problem}>{problem}</span> : found}
          </span>
          {row.last ? <span className={s.foundWhen}>{problem ? found : row.last.when}</span> : null}
        </span>
        <span className={s.dots} aria-label={`Last ${dots.length} runs`}>
          {dots.map((d) => (
            <Tip key={d.id} label={d.label}>
              <i data-tone={RUN_STATE_INFO[d.state].tone} data-live={d.state === 'running' || undefined} />
            </Tip>
          ))}
        </span>
        <span className={s.next}>{item.paused ? '' : (row.next?.replace(/^next /, '') ?? (item.trigger.kind === 'manual' ? 'by hand' : 'on its event'))}</span>
        <span className={s.rowMore} onClick={(e) => e.stopPropagation()}>
          <ActionsDropdown items={menu()}>
            <IconButton size="small" icon="more" label={`What to do with ${item.name}`} />
          </ActionsDropdown>
        </span>
      </div>
    </ActionsContext>
  );
});
