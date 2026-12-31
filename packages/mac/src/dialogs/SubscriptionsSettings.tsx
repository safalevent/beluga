import { type FormEvent, type ReactNode, useEffect, useState } from 'react';
import { runtimeMark } from '@beluga/shared/agent-marks.js';
import { resetWords } from '@beluga/shared/run-failure.js';
import { MAIN_SUBSCRIPTION, SUBSCRIPTION_NAME_MAX, SUBSCRIPTION_RUNTIMES, type SubscriptionRuntime } from '@beluga/shared/subscriptions.js';
import { windowsOf } from '@beluga/ui/usage-cards.js';
import { Icon } from '../components/Icon.js';
import { type ActionItem, ActionsDropdown } from '../components/SpecMenu.js';
import { Button, Dot, IconButton } from '../components/ui.js';
import { useApi, useApp, useMachine } from '../lib/beluga.js';
import { thisComputer } from '../lib/os-words.js';
import { type SubscriptionView, subscriptionViews } from '../lib/subscriptions.js';
import { Group, Row } from './settings-controls.js';
import s from './settings.module.css';

// agent-wording: claude (the provider whose accounts these are, by name)
const LABELS: Readonly<Record<SubscriptionRuntime, string>> = { claude: 'Claude', codex: 'Codex' };

const errorText = (err: unknown): string => (err instanceof Error ? err.message.replace(/^Bad arguments for [\w.]+: /, '') : String(err));

/** What's being done to one of them, in the list itself. */
type Doing = { readonly kind: 'add' } | { readonly kind: 'rename' | 'remove'; readonly sub: SubscriptionView };

/** "5-hour 42% · Weekly 10%", or what keeps it from running. */
function standing(sub: SubscriptionView, now: number): { tone: 'ok' | 'warn' | 'muted'; words: string; detail: string } {
  const used = windowsOf(sub.state.usage).map((w) => `${w.label} ${w.pct}%`).join(' · ');
  const detail = [sub.state.usage?.plan, used].filter(Boolean).join(' · ');
  if (sub.state.signedIn === false) return { tone: 'warn', words: 'Not signed in', detail: 'Sign in, then come back here.' };
  if ((sub.state.limitedUntil ?? 0) > now) return { tone: 'warn', words: `At its limit until ${resetWords(sub.state.limitedUntil!, now)}`, detail };
  return sub.state.signedIn ? { tone: 'ok', words: 'Signed in', detail } : { tone: 'muted', words: '', detail };
}

/** The account's email beside a name of yours that isn't it: the name alone could be another account's. */
function detailOf(sub: SubscriptionView, detail: string): ReactNode {
  const { email } = sub.state;
  if (!email || !sub.given || sub.given.toLowerCase() === email.toLowerCase()) return detail || undefined;
  return (
    <>
      Account: <span translate="no">{email}</span>
      {detail ? ` · ${detail}` : null}
    </>
  );
}

/** Your own name for one, typed where it goes; left empty, it goes by `unnamed`. */
function NameForm({ name = '', unnamed, action, onSave, onCancel }: { name?: string | undefined; unnamed: string; action: string; onSave: (name: string | null) => void; onCancel: () => void }) {
  const [text, setText] = useState(name);
  const submit = (ev: FormEvent): void => {
    ev.preventDefault();
    onSave(text.trim() || null);
  };
  return (
    <form className={s.endpointForm} onSubmit={submit}>
      <label className={s.endpointField}>
        <span>Name</span>
        <input className={s.text} aria-label="Subscription name" value={text} maxLength={SUBSCRIPTION_NAME_MAX} placeholder={unnamed} onChange={(ev) => setText(ev.target.value)} autoFocus />
      </label>
      <div className={s.endpointBar}>
        <Button size="small" variant="quiet" onClick={onCancel}>
          Cancel
        </Button>
        <Button size="small" variant="primary" type="submit">
          {action}
        </Button>
      </div>
    </form>
  );
}

/** One provider's subscriptions: yours first, then the ones you added. */
function Provider({ runtime }: { runtime: SubscriptionRuntime }) {
  const api = useApi();
  const prefs = useApp((st) => st.prefs);
  const states = useApp((st) => st.subscriptionState);
  const [doing, setDoing] = useState<Doing>();
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const label = LABELS[runtime];
  const list = subscriptionViews({ prefs, subscriptionState: states }, runtime);
  const several = list.length > 1;
  const now = Date.now();
  const run = (work: Promise<unknown>): void => {
    setBusy(true);
    setError('');
    void work.then(() => setDoing(undefined), (err: unknown) => setError(errorText(err))).finally(() => setBusy(false));
  };
  const open = (next: Doing): void => {
    setError('');
    setDoing(next);
  };
  const menuOf = (sub: SubscriptionView): ActionItem[] => [
    { label: 'Make Default', icon: 'check', disabled: sub.isDefault, onSelect: () => run(api.subscriptions.setDefault(runtime, sub.id)) },
    { label: 'Rename…', icon: 'pencil', onSelect: () => open({ kind: 'rename', sub }) },
    { label: 'Sign In Again', icon: 'person', onSelect: () => run(api.subscriptions.signIn(runtime, sub.id)) },
    ...(sub.id === MAIN_SUBSCRIPTION ? [] : [{ label: 'Remove…', icon: 'trash' as const, danger: true, separate: true, onSelect: () => open({ kind: 'remove', sub }) }]),
  ];
  return (
    <div className={s.provider} data-testid={`subscriptions-${runtime}`}>
      {/* With only the sign-in you have there is one quiet row: nothing to choose, nothing to explain. */}
      <div className={s.row}>
        <Icon name={runtimeMark(runtime)} size={18} />
        <div className={s.rowText}>
          <div className={s.rowLabel}>{label}</div>
          <div className={s.rowDetail}>{several ? 'Chats use the default one, unless you or the project pick another.' : 'Add another account, such as one for work.'}</div>
        </div>
        <div className={s.control}>
          <Button size="small" icon="plus" disabled={busy} onClick={() => open({ kind: 'add' })}>
            Add Subscription
          </Button>
        </div>
      </div>
      {doing?.kind === 'add' ? <NameForm unnamed="Your account’s email" action="Add and Sign In" onCancel={() => setDoing(undefined)} onSave={(name) => run(api.subscriptions.add(runtime, name))} /> : null}
      {several
        ? list.map((sub) => {
            const at = standing(sub, now);
            if (doing?.kind === 'rename' && doing.sub.id === sub.id) return <NameForm key={sub.id} name={sub.given} unnamed={sub.state.email ?? 'Your account’s email'} action="Rename" onCancel={() => setDoing(undefined)} onSave={(name) => run(api.subscriptions.rename(runtime, sub.id, name))} />;
            if (doing?.kind === 'remove' && doing.sub.id === sub.id)
              return (
                <div key={sub.id} className={s.endpointForm} role="group" aria-label={`Remove ${sub.name}`}>
                  <div>
                    Remove “<span translate="no">{sub.name}</span>”? {label} signs out of it on {thisComputer()}. Conversations stay, and chats that use it go on with your default one.
                  </div>
                  <div className={s.endpointBar}>
                    <Button size="small" variant="quiet" onClick={() => setDoing(undefined)}>
                      Cancel
                    </Button>
                    <Button size="small" variant="danger" disabled={busy} onClick={() => run(api.subscriptions.remove(runtime, sub.id))}>
                      {busy ? 'Signing Out…' : 'Remove'}
                    </Button>
                  </div>
                </div>
              );
            return (
              <Row key={sub.id} name label={sub.name} detail={detailOf(sub, at.detail)}>
                {sub.isDefault ? <span className={s.agentYours}>Default</span> : null}
                <Dot tone={at.tone} />
                {at.words}
                {sub.state.signedIn === false ? (
                  <Button size="small" disabled={busy} onClick={() => run(api.subscriptions.signIn(runtime, sub.id))}>
                    Sign In
                  </Button>
                ) : null}
                <ActionsDropdown items={menuOf(sub)}>
                  <IconButton icon="more" label={`More for ${sub.name}`} />
                </ActionsDropdown>
              </Row>
            );
          })
        : null}
      {error ? <div className={s.endpointError}>{error}</div> : null}
    </div>
  );
}

/**
 * Settings › Agent › Subscriptions: several sign-ins for one provider (a work Claude account beside
 * yours), and which one is the default. Each is named after its account, unless you name it. What each has
 * used is its own. The names and the emails stay on this computer.
 */
export function SubscriptionsSettings() {
  const api = useApi();
  const machine = useMachine();
  const runtimes = useApp((st) => st.runtimes);
  const prefs = useApp((st) => st.prefs.subscriptions);
  // Looked at again when you come back from signing in.
  useEffect(() => {
    const check = (): void => void api.subscriptions.check().catch(() => undefined);
    check();
    window.addEventListener('focus', check);
    return () => window.removeEventListener('focus', check);
  }, [api]);
  // Another computer's are managed there: not even their names come here.
  if (machine) return null;
  const shown = SUBSCRIPTION_RUNTIMES.filter((rt) => (prefs[rt]?.extra.length ?? 0) > 0 || runtimes.some((r) => r.id === rt && r.available !== false));
  return shown.length ? (
    <Group title="Subscriptions">
      {shown.map((rt) => (
        <Provider key={rt} runtime={rt} />
      ))}
    </Group>
  ) : null;
}
