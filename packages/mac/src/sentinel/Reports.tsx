import { useEffect, useState } from 'react';
import type { RunSummary, Sentinel, SentinelState } from '@beluga/core/sentinel/model.js';
import { Markdown } from '../chat/Markdown.js';
import { Icon } from '../components/Icon.js';
import { ProjectIcon } from '../components/ProjectIcon.js';
import { useApi, useApp } from '../lib/beluga.js';
import { ago } from '../tasks/tasks-model.js';
import { SectionHead } from './DashboardPage.js';
import { RunPill } from './marks.js';
import { PlaceTag } from './place.js';
import { headlineOf, iconOf, latestOf } from './sentinel-model.js';
import type { SentinelActions } from './use-sentinel.js';
import s from './home.module.css';

/** This many at first (the newest), the rest one click away. */
const FIRST = 6;
/** Longer than this folds. */
const LONG = 280;

/** What a report says after its headline (the row above has that already); nothing more: undefined. */
function restOf(report: string | undefined, line: string): string | undefined {
  const text = report?.trim();
  if (!text) return undefined;
  const [first = '', ...more] = text.split('\n');
  return (first.replace(/^#+\s*/, '').trim() === line.trim() ? more.join('\n').trim() : text) || undefined;
}

/** Each sentinel's latest run that wrote something down: the table says what it found, this is the rest of it, newest first. */
export function Reports({ state, now, a }: { state: SentinelState; now: number; a: SentinelActions }) {
  const api = useApi();
  const [all, setAll] = useState(false);
  const [reports, setReports] = useState<ReadonlyMap<string, string | undefined>>(new Map());
  const latest = latestOf(state, undefined).filter(({ run }) => run.state !== 'running');
  const wanted = latest.map(({ run }) => run.id).join(' ');
  useEffect(() => {
    let alive = true;
    for (const id of wanted.split(' ')) {
      if (!id || reports.has(id)) continue;
      api.sentinel.runGet(id).then(
        (r) => alive && setReports((was) => new Map(was).set(id, r.report)),
        // Its report is gone (cleaned up): the row still says what it found.
        () => alive && setReports((was) => new Map(was).set(id, undefined)),
      );
    }
    return () => {
      alive = false;
    };
  }, [api, wanted]);
  const written = latest.flatMap(({ sentinel, run }) => {
    const rest = restOf(reports.get(run.id), headlineOf(run));
    return rest ? [{ sentinel, run, rest }] : [];
  });
  if (!written.length) return null;
  return (
    <div className={s.latest} role="feed" aria-label="Latest reports">
      <SectionHead title="Latest reports" />
      <div className={s.messages}>
        {(all ? written : written.slice(0, FIRST)).map((x) => (
          <Report key={x.run.id} {...x} now={now} a={a} />
        ))}
      </div>
      {written.length > FIRST ? (
        <button type="button" className={s.messageMore} onClick={() => setAll(!all)}>
          {all ? 'Show fewer' : `Show ${written.length - FIRST} more`}
        </button>
      ) : null}
    </div>
  );
}

function Report({ sentinel, run, rest, now, a }: { sentinel: Sentinel; run: RunSummary; rest: string; now: number; a: SentinelActions }) {
  const projects = useApp((st) => st.projects);
  const project = sentinel.projectId ? projects.find((p) => p.id === sentinel.projectId) : undefined;
  const [open, setOpen] = useState(false);
  const line = headlineOf(run);
  return (
    <article className={s.message} data-run={run.id} aria-label={`${sentinel.name}: ${line}`}>
      <button type="button" className={s.messageHead} onClick={() => a.openRun(run.id)}>
        <Icon name={iconOf(sentinel.icon)} size={13} />
        <strong>{sentinel.name}</strong>
        {project ? <ProjectIcon id={project.id} name={project.name} size={13} /> : null}
        <PlaceTag item={sentinel} />
        <span className={s.grow} />
        {run.state === 'done' ? null : <RunPill state={run.state} />}
        <span className={s.messageWhen}>{ago(run.endedAt ?? run.startedAt, now)}</span>
      </button>
      <div className={s.messageLine}>{line}</div>
      <div className={s.messageBody} data-open={open || undefined}>
        <Markdown text={rest} tasks />
      </div>
      {rest.length > LONG ? (
        <button type="button" className={s.messageMore} onClick={() => setOpen(!open)}>
          {open ? 'Show less' : 'Show all'}
        </button>
      ) : null}
    </article>
  );
}
