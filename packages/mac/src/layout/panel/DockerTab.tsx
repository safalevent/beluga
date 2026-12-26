import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { type DockerSeen, dockerFor, dockerState, dockerWhose } from '@beluga/shared/docker-seen.js';
import { channelOf } from '@beluga/core/store.js';
import { Button, Dot, Empty, IconButton, cx } from '../../components/ui.js';
import { toast, useApi, useApp, useBeluga } from '../../lib/beluga.js';
import { oneAtATime } from '../../lib/one-at-a-time.js';
import { focusTerminal, showPanelTab } from '../../lib/panel.js';
import { openExternal } from '../../lib/system.js';
import { everyWhileShown } from '../../lib/window-active.js';
import { claimShell } from '../../lib/ws-shells.js';
import b from '../../claude-code/background.module.css';
import s from './docker.module.css';

/**
 * The right panel's Docker (BLG-1840), beside Terminal and Background: the containers this chat made or
 * uses, then the others of its project, live, with the log of the one you pick. The list comes with
 * Docker's own events; CPU, memory and the log are read only while they show.
 */

const USE_MS = 5_000;
const LOG_MS = 1_500;

type Use = Readonly<Record<string, { readonly cpu: string; readonly memory: string }>>;

const nameOf = (c: DockerSeen): string => c.service ?? c.name;
const toneOf = (c: DockerSeen): 'ok' | 'warn' | 'error' | 'muted' => (c.trouble ? 'error' : c.state === 'running' ? (c.health === 'starting' ? 'warn' : 'ok') : c.state === 'stopped' ? 'muted' : 'warn');

/** What is on screen has containers (the tab is there), and how they are (its dot). */
export function useDockerSummary(wsId: string | undefined): { readonly any: boolean; readonly tone?: 'ok' | 'error' } {
  const docker = useApp((st) => st.docker);
  const projects = useApp((st) => st.projects);
  if (!wsId || !docker) return { any: false };
  const { mine, others } = dockerFor(docker, projects, wsId);
  // The dot is about this chat's own; the project's others are there to look at.
  const tone = mine.some((c) => c.trouble) ? 'error' : mine.some((c) => c.state === 'running') ? 'ok' : undefined;
  return { any: mine.length + others.length > 0, ...(tone ? { tone } : {}) };
}

export function DockerTab({ wsId }: { wsId: string }) {
  const api = useApi();
  const docker = useApp((st) => st.docker);
  const projects = useApp((st) => st.projects);
  const { mine, others, kin } = dockerFor(docker, projects, wsId);
  const all = [...mine, ...others];
  const [picked, setPicked] = useState<string>();
  const [use, setUse] = useState<Use>({});
  const running = all.filter((c) => c.state === 'running').length;
  useEffect(() => {
    if (!running) return setUse({});
    let live = true;
    const look = oneAtATime(() => api.workspaces.dockerUse(wsId).then((u) => live && setUse(u as Use), () => undefined));
    look();
    const stop = everyWhileShown(look, USE_MS);
    return () => {
      live = false;
      stop();
    };
  }, [api, wsId, running]);
  const item = all.find((c) => c.id === picked) ?? all[0];
  if (!item)
    return (
      <div className={b.empty}>
        <Empty icon="container" title="No containers" detail="When a container of this project starts, in a chat, a terminal or anywhere else, it shows here with its log." />
      </div>
    );
  const pick = (by: number): void => setPicked(all[Math.max(0, Math.min(all.length - 1, all.indexOf(item) + by))]!.id);
  const group = (title: string, list: readonly DockerSeen[]) =>
    list.length ? (
      <div role="group" aria-label={title}>
        <div className={s.group}>{title}</div>
        {list.map((c, i) => (
          <div key={c.id}>
            {/* A stack of several says its name once, above them. */}
            {c.stack && c.stack !== list[i - 1]?.stack && list.filter((x) => x.stack === c.stack).length > 1 ? <div className={s.stack}>{c.stack}</div> : null}
            <Row c={c} on={c === item} whose={dockerWhose(c, kin)} use={use[c.id]} onPick={() => setPicked(c.id)} />
          </div>
        ))}
      </div>
    ) : null;
  return (
    <div className={cx(b.root, b.stack)}>
      <div className={b.side}>
        <div className={b.head}>
          <span className={b.headTitle}>{running ? `${running} running` : 'None running'}</span>
          {all.length > running ? <span className={b.dim}>of {all.length}</span> : null}
        </div>
        <div
          className={b.list}
          role="listbox"
          aria-label="Docker containers"
          tabIndex={0}
          onKeyDown={(e) => {
            if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
            e.preventDefault();
            pick(e.key === 'ArrowDown' ? 1 : -1);
          }}
        >
          {group('This chat', mine)}
          {group(mine.length ? 'Also in this project' : 'In this project', others)}
        </div>
      </div>
      <Detail key={item.id} wsId={wsId} c={item} shared={item.chats.filter((x) => !kin.has(x.id)).map((x) => x.name)} />
    </div>
  );
}

function Row({ c, on, whose, use, onPick }: { c: DockerSeen; on: boolean; whose: string | undefined; use: Use[string] | undefined; onPick: () => void }) {
  return (
    <div role="option" aria-selected={on} className={cx(b.row, on && b.rowOn)} title={`${c.name} · ${c.image}`} onClick={onPick}>
      <span className={b.markBox}>
        <Dot tone={toneOf(c)} />
      </span>
      <span className={b.rowText}>
        <span className={b.rowName}>{nameOf(c)}</span>
        <span className={b.rowWho}>{c.trouble ?? [dockerState(c), c.image, whose].filter(Boolean).join(' · ')}</span>
      </span>
      {use && c.state === 'running' ? (
        <span className={s.use}>
          {use.cpu} · {use.memory}
        </span>
      ) : null}
    </div>
  );
}

function Detail({ wsId, c, shared }: { wsId: string; c: DockerSeen; shared: readonly string[] }) {
  const api = useApi();
  const { client, ui } = useBeluga();
  const [busy, setBusy] = useState(false);
  const [asking, setAsking] = useState<'stop' | 'restart'>();
  const up = c.state !== 'stopped';
  const failed = (err: unknown): void => toast(client, err instanceof Error ? err.message : String(err), 'error');
  const act = (what: 'start' | 'stop' | 'restart'): void => {
    setAsking(undefined);
    setBusy(true);
    void api.workspaces.dockerAct(wsId, c.id, what).catch(failed).finally(() => setBusy(false));
  };
  // Another chat works with it: say so before it goes down under it.
  const ask = (what: 'stop' | 'restart'): void => (shared.length ? setAsking(what) : act(what));
  const shell = (): void => {
    const state = client.store.getState();
    const key = claimShell(wsId, state.terminals);
    api.workspaces.dockerShell(wsId, c.id, key).then(() => {
      ui.patch({ termKey: key });
      showPanelTab(client.store.getState(), 'terminal');
      focusTerminal();
    }, failed);
  };
  const view = useApp((st) => st.view);
  const fix = (): void => {
    const channel = channelOf(view.kind === 'workspace' ? view : { kind: 'workspace', id: wsId, tab: 'chat' });
    void client.api.session.submit(`The Docker container ${c.name} (${c.image}) has a problem: ${c.trouble}. Find out why and fix it. Look at \`docker logs ${c.name}\` and \`docker inspect ${c.name}\` first. Don't delete a volume.`, { channel }).catch(failed);
  };
  return (
    <section className={b.output} aria-label={`Container ${nameOf(c)}`}>
      <div className={b.outputHead}>
        <span className={b.outputTitle} title={c.name}>
          {nameOf(c)}
        </span>
        {c.ports.map((port) => (
          <Button key={port} size="small" variant="quiet" title={`Open http://localhost:${port} in your browser`} onClick={() => void openExternal(`http://localhost:${port}`)}>
            :{port}
          </Button>
        ))}
        <span className={b.flex} />
        {c.state === 'running' ? <IconButton size="small" icon="terminal" label="Open a Shell in It" onClick={shell} /> : null}
        {up ? <IconButton size="small" icon="refresh" label="Restart" disabled={busy} onClick={() => ask('restart')} /> : null}
        {up ? <IconButton size="small" icon="stop" label="Stop" disabled={busy} onClick={() => ask('stop')} /> : <IconButton size="small" icon="play" label="Start" disabled={busy} onClick={() => act('start')} />}
      </div>
      {asking ? (
        <div className={s.strip}>
          <span className={s.stripText}>
            {shared.join(', ')} {shared.length > 1 ? 'use' : 'uses'} it too.
          </span>
          <Button size="small" variant="quiet" onClick={() => setAsking(undefined)}>
            Cancel
          </Button>
          <Button size="small" onClick={() => act(asking)}>
            {asking === 'stop' ? 'Stop Anyway' : 'Restart Anyway'}
          </Button>
        </div>
      ) : c.trouble ? (
        <div className={s.strip}>
          <span className={cx(s.stripText, s.trouble)}>{c.trouble}</span>
          {view.kind === 'workspace' ? (
            <Button size="small" icon="sparkles" onClick={fix}>
              Ask the Agent to Fix It
            </Button>
          ) : null}
        </div>
      ) : null}
      <Log wsId={wsId} c={c} />
    </section>
  );
}

function Log({ wsId, c }: { wsId: string; c: DockerSeen }) {
  const api = useApi();
  const [text, setText] = useState<string>();
  const body = useRef<HTMLPreElement>(null);
  const atEnd = useRef(true);
  const live = c.state !== 'stopped';
  useEffect(() => {
    let alive = true;
    const look = oneAtATime(() => api.workspaces.dockerLog(wsId, c.id).then((t) => alive && setText(t as string), () => alive && setText((was) => was ?? '')));
    look();
    const stop = live ? everyWhileShown(look, LOG_MS) : undefined;
    return () => {
      alive = false;
      stop?.();
    };
  }, [api, wsId, c.id, live]);
  // Following the end while you're there; once you scroll up, it stays where you are.
  useLayoutEffect(() => {
    const el = body.current;
    if (el && atEnd.current) el.scrollTop = el.scrollHeight;
  }, [text]);
  if (!text?.trim()) return <div className={b.dimPad}>{text === undefined ? 'Reading its log…' : live ? 'Nothing written yet. It shows here as it comes.' : 'It wrote nothing.'}</div>;
  return (
    <pre
      ref={body}
      className={cx(b.text, 'selectable')}
      tabIndex={0}
      onScroll={(e) => {
        const el = e.currentTarget;
        atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 24;
      }}
    >
      {text}
    </pre>
  );
}
