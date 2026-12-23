import type { FactoryView } from '@beluga/shared/factory.js';
import { awayLine, awayWords } from '@beluga/shared/factory-away.js';
import { Icon } from '../../components/Icon.js';
import { Button } from '../../components/ui.js';
import { Group, Row } from '../../dialogs/settings-controls.js';
import { useActions } from '../../lib/actions.js';
import { thisComputer } from '../../lib/os-words.js';
import { useBeluga } from '../../lib/beluga.js';
import { pickRunsOn } from '../../chat/RunsOn.js';
import { onMachine } from '../../machines/pane-model.js';
import { factoryMachineId } from '../../machines/runs-on-model.js';
import { runnerLine } from './own-sign-out.js';
import { workCounts, workLine } from './page-model.js';

/**
 * The factory's page (BLG-1639), its read parts: Work (how many chats and
 * worktrees you may see, and how many run now), Health and Models. Slots for Files and Desktop
 * (BLG-1664) and Accounts (the accounts milestone) sit between them in FactorySettings.
 */

/** Close Settings and go to a view (the page lives in Settings › Your Computers). */
function useLeaveTo(): (run: () => void) => void {
  const { ui } = useBeluga();
  return (run) => {
    ui.patch({ settings: undefined });
    run();
  };
}

/**
 * The page's one main action: a new chat on this factory. Runs on for chats outside a project is set
 * to it, and the chat starts with your default Runs With there (start-there.ts withRunsWith).
 */
export function NewChatOn({ factory }: { readonly factory: FactoryView }) {
  const actions = useActions();
  const leave = useLeaveTo();
  const start = (): void =>
    leave(() => {
      pickRunsOn(undefined, factoryMachineId(factory));
      actions.run({ type: 'new_chat', projectId: 'chats' });
    });
  return (
    <Button variant="primary" icon="plus" onClick={start} disabled={!factory.online} title={factory.online ? `A new chat on ${factory.name}` : awayLine(factory, thisComputer())} data-factory-new-chat>
      New Chat
    </Button>
  );
}

/**
 * Its chats and worktrees as one count, never a list: the sidebar and Worktrees list them, and a
 * factory can have hundreds (BLG-1732).
 */
export function WorkGroup({ factory, showInSidebar }: { readonly factory: FactoryView; readonly showInSidebar: () => void }) {
  const actions = useActions();
  const leave = useLeaveTo();
  const line = workLine(workCounts(factory));
  return (
    <Group title="Work">
      <div data-factory-work>
        <Row label="Chats and Worktrees" detail={line ?? `Nothing there yet. Start a chat with New Chat, or pick ${factory.name} under Runs on.`}>
          {line ? (
            <Button variant="quiet" icon="rows" onClick={showInSidebar}>
              Show in Sidebar
            </Button>
          ) : null}
        </Row>
      </div>
      <Row label="Clean Up" detail={`Every worktree on ${factory.name} you may see: what is ready to clean up, and what is archived.`}>
        <Button variant="quiet" icon="branch" onClick={() => leave(() => actions.run({ type: 'view', view: onMachine(factoryMachineId(factory), { kind: 'worktrees' }) }))} disabled={!factory.online} data-factory-worktrees>
          Manage Worktrees…
        </Button>
      </Row>
    </Group>
  );
}

const HEALTH_WORD = { ok: 'Well', warn: 'Needs a Look', bad: 'Not Well' } as const;

export function HealthGroup({ factory }: { readonly factory: FactoryView }) {
  const h = factory.health;
  return (
    <Group title="Health">
      <div data-factory-health={h?.level ?? 'unknown'}>
        <Row label={factory.online ? (h ? HEALTH_WORD[h.level] : 'Not Checked Yet') : factory.away ? awayWords(factory.away, factory.name, thisComputer()).label : 'Offline'} detail={factory.online ? (h?.line ?? 'It checks its disk, sign-ins and models every few minutes.') : factory.away ? awayLine(factory, thisComputer()) : `${factory.name} doesn’t answer now.`}>
          {!factory.online || h ? <Icon name={!factory.online || h?.level === 'bad' ? 'alert' : h?.level === 'warn' ? 'info' : 'check'} size={14} /> : null}
        </Row>
      </div>
    </Group>
  );
}

/** What work there can run with besides your own sign-in, for a member to read. Admins see the same in their Models group, with its controls. */
export function ModelsGroup({ factory }: { readonly factory: FactoryView }) {
  return (
    <Group title="Models">
      {factory.runners.length ? (
        factory.runners.map((r) => (
          <div key={r.id} data-factory-model={r.id}>
            <Row label={r.label} detail={runnerLine(r)} />
          </div>
        ))
      ) : (
        <Row label="Only Your Own Sign-In" detail={`${factory.name} has no sign-ins or local models of its own yet. Work there runs with each person’s own.`} />
      )}
    </Group>
  );
}
