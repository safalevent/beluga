import { useMemo, useState } from 'react';
import { Icon } from '../../components/Icon.js';
import { ActionsContext, ActionsDropdown, type ActionItem } from '../../components/SpecMenu.js';
import { IconButton, cx } from '../../components/ui.js';
import { NewChatRow, Row, Section } from '../../layout/sidebar-parts.js';
import side from '../../layout/Sidebar.module.css';
import pg from '../../layout/project-groups.module.css';
import { pickRunsOn } from '../../chat/RunsOn.js';
import { useActions } from '../../lib/actions.js';
import { useBeluga } from '../../lib/beluga.js';
import { setPrefs, usePrefs } from '../../lib/prefs.js';
import { factoryMachineId } from '../../machines/runs-on-model.js';
import { RemoteTree } from '../../machines/RemoteTree.js';
import { rowKey } from '../../machines/remote-nesting.js';
import { PresenceDot } from '../../network/Avatars.js';
import { factoryLine, roleWord } from '../join/factory-words.js';
import { InviteSheet } from '../page/InviteSheet.js';
import { openFactoryJoin } from '../join/join-sheet.js';
import { type FactoryView, meOn } from '@beluga/shared/factory.js';
import { awayWords } from '@beluga/shared/factory-away.js';
import { thisComputer } from '../../lib/os-words.js';
import { openFactorySettings } from '../settings/open-settings.js';
import { FACTORIES_SECTION, type FactoryGroup, factoryFoldKey, factoryGroupsOf, othersOpen, othersOpenKey, presenceLine, toggled } from './factory-groups.js';
import type { FactoryMark } from './sidebar-model.js';
import { useSidebarWork } from './use-sidebar-work.js';
import { undoLater } from './change-later.js';
import { laterLine } from '@beluga/shared/factory-later.js';

/**
 * The sidebar's Factories section (BLG-1629): one group per factory you're in, between Projects and
 * your friends. A group is the factory's work: yours (Mine), then other members' (Others', folded
 * until you open it). Invite and Settings are behind its •••. The section's + joins one more. In no
 * factory there is no section at all: the ways in are an invite and Settings › Your Computers › Add a Computer… › •••.
 */
export function FactoriesSection() {
  const { factories, factorySources, marks } = useSidebarWork();
  const groups = useMemo(() => factoryGroupsOf(factories, factorySources, marks, factoryMachineId), [factories, factorySources, marks]);
  if (!groups.length) return null;
  const join = <IconButton size="small" icon="plus" label="Join a Factory" onClick={() => openFactoryJoin()} />;
  return (
    <Section id={FACTORIES_SECTION} title="Factories" action={join}>
      <div role="group" aria-label="Factories">
        {groups.map((g) => (
          <FactoryGroupView key={g.factory.id} group={g} marks={marks} />
        ))}
      </div>
    </Section>
  );
}

/** At the row's right: the dot while it's online, else why it can't be reached in a few words. */
function FactoryPresence({ factory, words }: { readonly factory: FactoryView; readonly words: string }) {
  const away = factory.online ? undefined : factory.away;
  if (factory.online || (!away && !factory.reconnecting)) {
    return (
      <span className={side.status} data-factory-presence title={words}>
        <PresenceDot state={factory.online ? 'online' : 'offline'} size={7} label={words} />
      </span>
    );
  }
  return (
    <span className={cx(side.away, away && away !== 'unknown' && side.awayWhy)} data-factory-presence={away ?? 'reconnecting'} title={words}>
      {away ? awayWords(away, factory.name, thisComputer()).label : 'Reconnecting'}
      {away === 'unknown' ? <PresenceDot state="offline" size={7} label={words} /> : <Icon name={away ? 'plug' : 'refresh'} size={12} />}
    </span>
  );
}

/** What you settled, archived or deleted while it was away and it doesn't have yet, each with its Undo. */
function LaterRow({ factory }: { readonly factory: FactoryView }) {
  const { home } = useBeluga();
  const waiting = (factory.later ?? []).filter((l) => !l.sent);
  if (!waiting.length) return null;
  const items: ActionItem[] = waiting.map((l) => ({ label: `Undo: ${laterLine(l)}`, icon: 'undo', onSelect: () => undoLater(home, factoryMachineId(factory), l.id) }));
  // Under the factory's own name, so a narrow sidebar cuts nothing off.
  const label = waiting.length === 1 ? '1 change waits' : `${waiting.length} changes wait`;
  return (
    <ActionsContext items={() => items}>
      <Row
        indent={1}
        data-factory-later={factory.id}
        icon={<Icon name="clock" size={13} />}
        label={label}
        detail={`${label} for ${factory.name}. Beluga sends ${waiting.length === 1 ? 'it' : 'them'} when ${factory.name} is back.\n${waiting.map(laterLine).join('\n')}`}
        trailing={
          <ActionsDropdown items={items}>
            <IconButton size="small" icon="more" label={`What waits for ${factory.name}`} onClick={(e) => e.stopPropagation()} />
          </ActionsDropdown>
        }
      />
    </ActionsContext>
  );
}

function FactoryGroupView({ group, marks }: { readonly group: FactoryGroup; readonly marks: ReadonlyMap<string, FactoryMark> }) {
  const { factory, mine, others } = group;
  const { ui } = useBeluga();
  const actions = useActions();
  const { folded } = usePrefs();
  const [inviting, setInviting] = useState(false);
  const shut = folded.includes(factoryFoldKey(factory.id));
  const othersShown = othersOpen(folded, factory.id);
  const presence = presenceLine(factory, meOn(factory));
  const toggle = (key: string): void => setPrefs({ folded: toggled(folded, key) });
  // A new chat with Runs on set to the factory, as its page's New Chat does.
  const newChat = (): void => {
    pickRunsOn(undefined, factoryMachineId(factory));
    actions.run({ type: 'new_chat', projectId: 'chats' });
  };
  const menu: ActionItem[] = [
    ...(factory.you.role === 'admin' ? [{ label: 'Invite People…', icon: 'plus' as const, onSelect: () => setInviting(true) }] : []),
    { label: `${factory.name} Settings…`, icon: 'gear', onSelect: () => openFactorySettings(ui, factory.id) },
  ];
  return (
    <div data-factory-group={factory.id}>
      <ActionsContext items={() => menu}>
        <Row
          className={side.projectRow}
          aria-expanded={!shut}
          aria-label={`${factory.name}, ${presence}`}
          data-factory-head={factory.id}
          icon={
            <span className={pg.projectIcon}>
              <span className={pg.foldButton} aria-hidden="true">
                <Icon name="chevronRight" size={9} className={cx(pg.disclosure, !shut && pg.disclosureOpen)} />
              </span>
              <Icon name="factory" size={14} />
            </span>
          }
          label={factory.name}
          detail={`${factory.name} · ${roleWord(factory.you.role)} · ${presence}\n${factoryLine(factory)}`}
          onClick={() => toggle(factoryFoldKey(factory.id))}
          trailing={
            <>
              <span className={side.hoverTools}>
                <ActionsDropdown items={menu}>
                  <IconButton size="small" icon="more" label={`More for ${factory.name}`} onClick={(e) => e.stopPropagation()} />
                </ActionsDropdown>
              </span>
              {/* side.status: a grid cell centred on the row's line, as other rows' trailing dots (an inline span sat on the text's baseline). */}
              <FactoryPresence factory={factory} words={presence} />
            </>
          }
        />
      </ActionsContext>
      <LaterRow factory={factory} />
      {shut ? null : (
        <>
          {mine.map((n) => (
            <RemoteTree key={rowKey(n.row)} node={n} indent={1} marks={marks} />
          ))}
          {/* Always there, also with nothing of yours yet: the way in. */}
          <NewChatRow indent={1} label="Start a chat here" title={factory.online ? `Start a chat on ${factory.name}` : presence} disabled={!factory.online} onClick={newChat} />
          {others.length ? (
            <Row
              indent={1}
              aria-expanded={othersShown}
              data-factory-others={factory.id}
              icon={<Icon name={othersShown ? 'chevronDown' : 'chevronRight'} size={10} />}
              label="Others’"
              detail={`What other members of ${factory.name} work on, and let people see`}
              trailing={<span className={side.sectionCount}>{others.length}</span>}
              onClick={() => toggle(othersOpenKey(factory.id))}
            />
          ) : null}
          {others.length && othersShown ? others.map((n) => <RemoteTree key={rowKey(n.row)} node={n} indent={2} marks={marks} />) : null}
        </>
      )}
      {inviting ? <InviteSheet factory={factory} close={() => setInviting(false)} /> : null}
    </div>
  );
}
