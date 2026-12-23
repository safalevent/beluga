import { Icon } from '../components/Icon.js';
import { Button } from '../components/ui.js';
import type { Need } from './sentinel-model.js';
import type { SentinelActions } from './use-sentinel.js';
import s from './list.module.css';

/**
 * What waits for you, on both of Sentinel's pages (the dashboards are the first one you see, so it
 * can't be on the list only): one quiet card, a line each, with the one thing to do about it.
 * `most`: the rest are one click away (`onAll`).
 */
export function NeedsYou({ needs, a, most = Infinity, onAll }: { needs: readonly Need[]; a: SentinelActions; most?: number; onAll?: () => void }) {
  if (!needs.length) return null;
  const shown = needs.slice(0, most);
  const rest = needs.length - shown.length;
  return (
    <section aria-label="Needs you" className={s.needs}>
      {shown.map((x) => (
        <div key={x.key} className={s.need} data-kind={x.kind} data-need={x.key}>
          <Icon name={x.kind === 'merge' ? 'merge' : x.kind === 'draft' || x.kind === 'changed' ? 'claude' : 'alert'} size={14} className={s.needIcon} />
          <button type="button" className={s.needText} title={`${x.title}. ${x.detail}`} onClick={() => (x.kind === 'merge' ? a.openRun(x.run.id) : a.open(x.sentinel.id))}>
            <strong>{x.title}</strong>
            <span>{x.detail}</span>
          </button>
          {x.kind === 'merge' ? (
            <>
              <Button size="small" variant="quiet" onClick={() => void a.act(() => a.api.decide(x.run.id, 'skip'), x.run.pr ? `#${x.run.pr.number} stays open` : 'Not now')}>
                Not Now
              </Button>
              <Button size="small" variant="merge" icon="merge" onClick={() => void a.act(() => a.api.decide(x.run.id, 'merge'), x.run.pr ? `Merged #${x.run.pr.number}` : 'Merged')}>
                Merge
              </Button>
            </>
          ) : (
            <>
              <Button size="small" variant="quiet" onClick={() => a.open(x.sentinel.id)}>
                Open
              </Button>
              {x.kind === 'trouble' ? null : (
                <Button size="small" icon="play" onClick={() => void a.setPaused(x.sentinel, false)}>
                  {x.kind === 'failing' ? 'Resume' : 'Turn On'}
                </Button>
              )}
            </>
          )}
        </div>
      ))}
      {rest > 0 ? (
        <button type="button" className={s.needMore} onClick={onAll}>
          {rest} more
          <Icon name="arrowRight" size={10} />
        </button>
      ) : null}
    </section>
  );
}
