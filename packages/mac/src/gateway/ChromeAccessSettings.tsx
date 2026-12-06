import { useCallback, useEffect, useState } from 'react';
import { CHROME_ANSWER_WORDS, type ChromeAccessView } from '@beluga/shared/chrome-answers.js';
import { Button } from '../components/ui.js';
import { Group } from '../dialogs/settings-controls.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import s from './access.module.css';

/**
 * Settings › People & access › Your Chrome: the projects where your agent uses Claude in Chrome
 * without asking (Always for <project> on its Chrome card), each with Ask Again, and your last
 * answers on Chrome cards, allowed or declined (core/chrome-access.ts).
 */

const EMPTY: ChromeAccessView = { projects: [], log: [] };

const when = (at: number): string => new Date(at).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

export function ChromeAccessSettings() {
  const { client } = useBeluga();
  const [view, setView] = useState<ChromeAccessView>(EMPTY);
  // A Chrome card answered while Settings is open: the list follows.
  const waiting = useApp((st) => st.approvals.length);
  const load = useCallback(() => {
    client.call('chrome.access').then(
      (v) => setView(v as ChromeAccessView),
      () => setView(EMPTY),
    );
  }, [client]);
  useEffect(load, [load, waiting]);
  const act = (call: Promise<unknown>): void => {
    call.then(load, (err: unknown) => client.store.dispatch({ type: 'toast', text: `Couldn't change it: ${err instanceof Error ? err.message : String(err)}`, level: 'error' }));
  };
  return (
    <Group title="Your Chrome">
      <div className={s.folders} role="group" aria-label="Projects where your agent uses Chrome without asking">
        <div className={s.capName}>Your agent uses Chrome without asking in</div>
        <div className={s.capDetail}>You chose Always for the project on a Chrome card. Friends’ agents still ask each time.</div>
        {view.projects.length ? (
          view.projects.map((p) => (
            <div key={p.root} className={s.folder}>
              <span title={p.root}>{p.name}</span>
              <Button size="small" variant="quiet" aria-label={`Ask again in ${p.name}`} onClick={() => act(client.call('chrome.revoke', p.root))}>
                Ask Again
              </Button>
            </div>
          ))
        ) : (
          <div className={s.empty}>No projects yet.</div>
        )}
      </div>
      <div className={s.folders} role="group" aria-label="Your answers on Chrome cards">
        <div className={s.capName}>Your answers</div>
        <div className={s.capDetail}>Each time an agent asked for your Chrome, newest first. Beluga keeps the last 100.</div>
        {view.log.length ? (
          <div role="list" aria-label="Chrome answers">
            {view.log.map((a) => (
              <div key={`${a.at}-${a.who}-${a.step}`} role="listitem" className={s.rule}>
                <div className={s.ruleText}>
                  <div className={s.ruleLabel}>
                    {CHROME_ANSWER_WORDS[a.answer]} · {a.step}
                  </div>
                  <div className={s.ruleMeta}>
                    {a.who}
                    {a.project ? ` · ${a.project}` : ''} · {when(a.at)}
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : (
          <div className={s.empty}>No answers yet. When an agent asks for your Chrome, your answer shows up here.</div>
        )}
        {view.log.length ? (
          <div className={s.folderAdd}>
            <Button size="small" variant="quiet" onClick={() => act(client.call('chrome.clearLog'))}>
              Clear Answers
            </Button>
          </div>
        ) : null}
      </div>
    </Group>
  );
}
