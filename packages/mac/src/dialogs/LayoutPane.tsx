import { HIDEABLE_BUTTONS } from '@beluga/ui/settings-menus.js';
import { foldsForCategories } from '../layout/attention-model.js';
import { useApi, useApp } from '../lib/beluga.js';
import { setPrefs, useChosenPrefs } from '../lib/prefs.js';
import { ArchiveSettledRow } from './ArchiveSettledRow.js';
import { Group, More, Row, Select, Switch } from './settings-controls.js';

const IDLE_DAYS: readonly number[] = [0, 1, 3, 7, 14, 30];
const idleWords = (days: number): string => (days === 0 ? 'Never' : `After ${days} day${days === 1 ? '' : 's'}`);

/** Settings › Appearance › Layout: what the sidebar, the chat and the toolbar show. */
export function LayoutPane() {
  const prefs = useChosenPrefs();
  const api = useApi();
  const daemonPrefs = useApp((st) => st.prefs);
  const idleChoices = [...new Set([...IDLE_DAYS, daemonPrefs.settleIdleDays])].sort((x, y) => x - y);
  // Your folds come back when it's off.
  const turnCategories = (on: boolean): void => {
    setPrefs(foldsForCategories(on, prefs));
    void api.session.setPrefs({ chatCategories: on });
  };
  return (
    <>
      <Group title="Sidebar">
        <Row label="Density">
          <Select
            label="Density"
            value={prefs.density}
            onChange={(v) => setPrefs({ density: v })}
            options={[
              { value: 'comfortable', label: 'Comfortable' },
              { value: 'compact', label: 'Compact' },
            ]}
          />
        </Row>
        <Row label="Sidebar categories" detail="Sort chats into Inbox, Working, Later and Settled.">
          <Switch label="Sidebar categories" on={daemonPrefs.chatCategories} onChange={turnCategories} />
        </Row>
        {daemonPrefs.chatCategories ? (
          <>
            <Row label="New chats in the Inbox" detail="At the bottom, the chat that waits longest is first.">
              <Select
                label="New chats in the Inbox"
                value={daemonPrefs.inboxNewChats}
                onChange={(v) => void api.session.setPrefs({ inboxNewChats: v })}
                options={[
                  { value: 'top', label: 'Top' },
                  { value: 'bottom', label: 'Bottom' },
                ]}
              />
            </Row>
            <Row label="Chat rows">
              <Select
                label="Chat rows"
                value={prefs.categoryRows}
                onChange={(v) => setPrefs({ categoryRows: v })}
                options={[
                  { value: 'one', label: 'One line' },
                  { value: 'two', label: 'Two lines' },
                ]}
              />
            </Row>
            <Row label="Settle when a pull request merges">
              <Switch label="Settle when a pull request merges" on={daemonPrefs.settleOnMerge} onChange={(v) => void api.session.setPrefs({ settleOnMerge: v })} />
            </Row>
            <Row label="Settle idle chats" detail="A chat with an open pull request stays.">
              <Select label="Settle idle chats" value={String(daemonPrefs.settleIdleDays)} onChange={(v) => void api.session.setPrefs({ settleIdleDays: Number(v) })} options={idleChoices.map((d) => ({ value: String(d), label: idleWords(d) }))} />
            </Row>
            <ArchiveSettledRow />
          </>
        ) : (
          <Row label="Unread in the sidebar" detail="Chats that finished or need you, at the top.">
            <Switch label="Unread in the sidebar" on={prefs.unreadSection} onChange={(v) => setPrefs({ unreadSection: v })} />
          </Row>
        )}
      </Group>
      <Group title="In the chat">
        <Row label="Conversation width">
          <Select
            label="Width"
            value={prefs.chatWidth}
            onChange={(v) => setPrefs({ chatWidth: v, chatWidthPicked: true })}
            options={[
              { value: 'narrow', label: 'Narrow' },
              { value: 'wide', label: 'Wide' },
              { value: 'full', label: 'Full window' },
            ]}
          />
        </Row>
        <Row label="Show times next to messages">
          <Switch label="Times" on={prefs.timestamps} onChange={(v) => setPrefs({ timestamps: v })} />
        </Row>
        <Row label="The agent's steps once it answers">
          <Select
            label="Steps"
            value={prefs.doneSteps}
            onChange={(v) => setPrefs({ doneSteps: v })}
            options={[
              { value: 'fold', label: 'Fold them away' },
              { value: 'show', label: 'Keep them showing' },
            ]}
          />
        </Row>
        <Row label="Sub-agents">
          <Select
            label="Sub-agents"
            value={daemonPrefs.subagents}
            onChange={(v) => void api.session.setPrefs({ subagents: v })}
            options={[
              { value: 'full', label: 'Every step' },
              { value: 'compact', label: 'One line each' },
              { value: 'hidden', label: 'Just a count' },
            ]}
          />
        </Row>
        <Row label="Open files from the chat in">
          <Select
            label="Open files from the chat in"
            value={prefs.chatFiles}
            onChange={(v) => setPrefs({ chatFiles: v })}
            options={[
              { value: 'viewer', label: 'Beluga' },
              { value: 'app', label: 'Their own app' },
            ]}
          />
        </Row>
      </Group>
      <Group title="Chats side by side">
        <Row label="Project colour on headers">
          <Switch label="Project colour on headers" on={prefs.splitTint} onChange={(on) => setPrefs({ splitTint: on })} />
        </Row>
        <Row label="Chats without the focus">
          <Select
            label="Chats without the focus"
            value={prefs.splitDim}
            onChange={(v) => setPrefs({ splitDim: v })}
            options={[
              { value: 'off', label: 'As they are' },
              { value: 'subtle', label: 'A little greyed' },
              { value: 'more', label: 'Greyed' },
            ]}
          />
        </Row>
      </Group>
      <Group title="Toolbar buttons">
        <More label="Show or hide buttons">
          {HIDEABLE_BUTTONS.map(([id, label]) => (
            <Row key={id} label={label}>
              <Switch label={label} on={!daemonPrefs.hiddenButtons.includes(id)} onChange={(v) => void api.session.setPrefs({ hiddenButtons: v ? daemonPrefs.hiddenButtons.filter((b) => b !== id) : [...daemonPrefs.hiddenButtons, id] })} />
            </Row>
          ))}
        </More>
      </Group>
    </>
  );
}
