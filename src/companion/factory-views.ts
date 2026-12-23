import type { FactoryItem, FactoryView, RunsWith } from '../shared/factory.js';
import { AGENTS, lockLine, maySee, mayWork, meOn, notRunningWhy } from '../shared/factory.js';
import { type FactoryAway, awayWords } from '../shared/factory-away.js';
import type { FactoryItemView, FactoryQueueView, FactoryRunsWithView, PhoneFactoryView } from './protocol.js';

/**
 * The factories you're in, as your phone shows them under Work (BLG-1543): its mark, its members
 * with their online dots, its chats and worktrees with their owners (others' Claimed ones read-only,
 * others' Private ones never sent), its queue with each item's end state, and what New Task may run
 * with there. Names only: no peer ids, no paths, and none of the admins' settings (the phone has none).
 */

const clip = (s: string, n: number): string => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const AGENT_NAMES = { claude: 'Claude', codex: 'Codex', opencode: 'OpenCode' } as const;

export function phoneFactories(factories: readonly FactoryView[] | undefined): PhoneFactoryView[] {
  return (factories ?? []).slice(0, 8).map(phoneFactory);
}

function phoneAway(away: FactoryAway, name: string): NonNullable<PhoneFactoryView['away']> {
  const w = awayWords(away, clip(name, 80), 'your computer');
  return { label: w.label, line: `${w.title}. ${w.sub}` };
}

function phoneFactory(f: FactoryView): PhoneFactoryView {
  // An older daemon leaves your peer id out: then nothing there is yours (never the factory's own, whose owner is '').
  const me = meOn(f) ?? '-';
  const admin = f.you.role === 'admin';
  const nameOf = (peer: string): string => (peer === me ? 'You' : (f.members.find((m) => m.peerId === peer)?.name ?? 'The factory'));
  const runsWith = runsWithOf(f);
  // A chat's worktree opens that chat; one whose chat isn't in your list says nothing of it.
  const chatOf = (i: FactoryItem): Pick<FactoryItemView, 'chat' | 'worktreeOf'> => {
    const chat = i.chat ? f.items.find((x) => x.item.kind === 'chat' && x.item.id === i.chat && maySee(x.owned, me)) : undefined;
    return chat ? { chat: clip(chat.item.id, 200), worktreeOf: clip(chat.title, 200) } : {};
  };
  return {
    id: f.id,
    name: clip(f.name, 80),
    kind: clip(f.kind, 80),
    icon: clip(f.icon, 40),
    online: f.online,
    ...(f.away ? { away: phoneAway(f.away, f.name) } : {}),
    admin,
    members: f.members.slice(0, 100).map((m) => ({ name: clip(m.name, 120), online: m.online, admin: m.role === 'admin', ...(m.peerId === me ? { you: true } : {}) })),
    items: f.items
      .filter((i) => maySee(i.owned, me))
      .slice(0, 200)
      .map(
        (i): FactoryItemView => ({
          kind: i.item.kind,
          id: clip(i.item.id, 200),
          title: clip(i.title, 200),
          ...(i.project ? { project: clip(i.project, 200) } : {}),
          owner: clip(nameOf(i.owned.owner), 120),
          mine: i.owned.owner === me,
          access: i.owned.access,
          readOnly: !mayWork(i.owned, me),
          running: i.running,
          ...chatOf(i),
          ...(i.unattended ? { unattended: true } : {}),
          ...(i.ended ? { ended: i.ended } : {}),
        }),
      ),
    queue: f.queue.slice(0, 100).map(
      (q): FactoryQueueView => ({
        id: q.id,
        what: clip(q.what, 400),
        owner: clip(nameOf(q.owner), 120),
        mine: q.owner === me,
        state: q.state,
        position: q.position,
        at: q.at,
        ...(q.why ? { why: clip(q.why, 400) } : {}),
        runsWith: clip(labelOf(q.runsWith, f, q.owner === me), 120),
        ...(q.unattended ? { unattended: true } : {}),
        ...(q.pr ? { pr: q.pr } : {}),
      }),
    ),
    runsWith,
    // Every member's page shows Health (BLG-1639), well or not.
    ...(f.health ? { health: { level: f.health.level, line: clip(f.health.line, 400) } } : {}),
    ...(lockLine(f.lock) ? { lock: clip(lockLine(f.lock)!, 400) } : {}),
  };
}

/**
 * What New Task may run with there, in the model selector's groups (BLG-1589): each agent under Mine
 * (greyed with why when you aren't signed in there) and under the factory's own subscription or key,
 * then its local models. Never its GitHub sign-in, never another member's.
 */
function runsWithOf(f: FactoryView): FactoryRunsWithView[] {
  const byAgent = AGENTS.flatMap((agent): FactoryRunsWithView[] => {
    const name = AGENT_NAMES[agent];
    const mine: FactoryRunsWithView = { label: `My ${name}`, group: `${name} · Mine`, value: { kind: 'mine', agent }, ...(f.you.signIns.includes(agent) ? {} : { why: clip(`Not signed in on ${f.name}: sign in on your computer`, 200) }) };
    const own = f.runners.flatMap((r): FactoryRunsWithView[] => ((r.kind === 'subscription' || r.kind === 'key') && r.agent === agent ? [{ label: clip(r.label, 120), group: clip(`${name} · ${r.label}`, 120), value: { kind: 'factory', id: r.id } }] : []));
    return [mine, ...own];
  });
  const local = f.runners.flatMap((r): FactoryRunsWithView[] => (r.kind === 'local' ? [{ label: clip(`${r.model} on ${f.name}`, 120), group: clip(`On ${f.name}`, 120), value: { kind: 'local', endpoint: r.endpoint, model: r.model }, ...(notRunningWhy(r, f.name) ? { why: clip(notRunningWhy(r, f.name)!, 200) } : {}) }] : []));
  return [...byAgent, ...local].slice(0, 16);
}

/**
 * What a piece of work runs with, in words, with the account by name when the factory said it
 * (BLG-1647): "Your Claude · a•••@example.com", "The factory’s Claude · k•••@example.com". Another
 * member's own account is never named: only whose it is.
 */
function labelOf(r: RunsWith, f: FactoryView, mine: boolean): string {
  const as = (account: string | undefined): string => (account ? ` · ${account}` : '');
  if (r.kind === 'local') return `${r.model} on ${f.name}`;
  if (r.kind === 'mine') return mine ? `Your ${AGENT_NAMES[r.agent]}${as(f.you.accounts?.find((a) => a.agent === r.agent)?.mine?.account)}` : `Its owner’s ${AGENT_NAMES[r.agent]}`;
  const [agent, id] = r.id.split(':');
  const main = id === 'main' ? f.you.accounts?.find((a) => a.agent === agent)?.factory : undefined;
  const runner = f.runners.find((x) => x.id === r.id);
  return `${main?.label ?? runner?.label ?? 'The factory’s own'}${as(main?.account ?? (runner?.kind === 'subscription' ? runner.account : undefined))}`;
}
