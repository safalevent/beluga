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
import { meOn } from '@beluga/shared/factory.js';
import { openFactorySettings } from '../settings/open-settings.js';
import { FACTORIES_SECTION, type FactoryGroup, factoryFoldKey, factoryGroupsOf, othersOpen, othersOpenKey, presenceLine, toggled } from './factory-groups.js';
import type { FactoryMark } from './sidebar-model.js';
import { useSidebarWork } from './use-sidebar-work.js';

/**
 * The sidebar's Factories section (BLG-1629): one group per factory you're in, between Projects and
 * your friends. A group is the factory's work: yours (Mine), then other members' (Others', folded
 * until you open it). Invite and Settings are behind its •••. The section's + joins one; in no factory, a quiet Join row (BLG-1638).
 */
export function FactoriesSection() {
  const { factories, factorySources, marks } = useSidebarWork();
  const groups = useMemo(() => factoryGroupsOf(factories, factorySources, marks, factoryMachineId), [factories, factorySources, marks]);
  const join = <IconButton size="small" icon="plus" label="Join a Factory" onClick={() => openFactoryJoin()} />;
  return (
    <Section id={FACTORIES_SECTION} title="Factories" action={join}>
      <div role="group" aria-label="Factories">
        {groups.map((g) => (
          <FactoryGroupView key={g.factory.id} group={g} marks={marks} />
        ))}
        {groups.length ? null : <Row className={side.hintRow} icon={<Icon name="factory" size={13} />} label="Join a Factory…" detail="A computer your team works on together. Open an invite link, or join with one here." onClick={() => openFactoryJoin()} data-factory-join />}
      </div>
    </Section>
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
              <span className={side.status} data-factory-presence title={presence}>
                <PresenceDot state={factory.online ? 'online' : 'offline'} size={7} label={presence} />
              </span>
            </>
          }
        />
      </ActionsContext>
      {shut ? null : (
        <>
          {mine.map((n) => (
            <RemoteTree key={rowKey(n.row)} node={n} indent={1} marks={marks} />
          ))}
          {/* Always there, also with nothing of yours yet: the way in. */}
          <NewChatRow indent={1} label="Start a chat here" title={factory.online ? `Start a chat on ${factory.name}` : `${factory.name} is offline`} disabled={!factory.online} onClick={newChat} />
          {others.length ? (
            <Row
              indent={1}
              aria-expanded={othersShown}
              data-factory-others={factory.id}
              icon={<Icon name={othersShown ? 'chevronDown' : 'chevronRight'} size={10} />}
              label="Others’"
              detail={`What other members of ${factory.name} work on, Open or Claimed`}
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
