import { useCallback, useEffect, useState } from 'react';
import { type FactoryView, SetupChecklist } from '@beluga/shared/factory.js';
import { Button } from '../../components/ui.js';
import { Group, Row } from '../../dialogs/settings-controls.js';
import { useActions } from '../../lib/actions.js';
import { useBeluga } from '../../lib/beluga.js';
import { setPanelTab } from '../../lib/panel.js';
import { onMachine } from '../../machines/pane-model.js';
import { factoryMachineId } from '../../machines/runs-on-model.js';
import { useFactoryCall } from './use-factory-call.js';

/**
 * The factory page's Desktop (BLG-1664): Open Desktop shows its desktop in the factory's own Desktop
 * tab. While it isn't installed, admins see Set Up Desktop (factory.setup.install with the desktop
 * tool, factory/desktop-tool.ts); members are told an admin sets it up. Mac only.
 */

type DesktopThere = 'checking' | 'there' | 'missing' | 'unknown';

const thereOf = (v: unknown): DesktopThere => {
  const list = SetupChecklist.safeParse(v);
  if (!list.success) return 'unknown';
  const tool = list.data.tools.find((t) => t.id === 'desktop');
  return tool ? (tool.there ? 'there' : 'missing') : 'unknown';
};

export function DesktopGroup({ factory }: { readonly factory: FactoryView }) {
  const call = useFactoryCall();
  const actions = useActions();
  const { ui } = useBeluga();
  const admin = factory.you.role === 'admin';
  const [there, setThere] = useState<DesktopThere>('checking');
  const [said, setSaid] = useState<string>();
  const load = useCallback(() => void call('factory.setup.status', [factory.id]).then((v) => setThere(thereOf(v)), () => setThere('unknown')), [call, factory.id]);
  useEffect(load, [load]);
  const open = (): void => {
    const view = { kind: 'assistant' } as const;
    ui.patch({ settings: undefined });
    actions.run({ type: 'view', view: onMachine(factoryMachineId(factory), view) });
    setPanelTab(view, 'desktop');
  };
  const setUp = (): void => {
    setSaid('Setting up its desktop… this takes a few minutes.');
    void call('factory.setup.install', [factory.id, 'desktop']).then((v) => {
      const r = v as { readonly state?: string; readonly why?: string; readonly command?: string } | undefined;
      setSaid(r?.state === 'needsAdmin' ? `${r.why} The command: ${r.command}` : r?.why ?? (r?.state === 'installed' || r?.state === 'already' ? 'Its desktop is ready.' : undefined));
      load();
    });
  };
  const missing = there === 'missing';
  return (
    <Group title="Desktop">
      <div data-factory-desktop={there}>
        <Row label={missing ? 'Not Set Up Yet' : `${factory.name}’s Desktop`} detail={said ?? (missing ? (admin ? 'Installs TigerVNC and Xfce there, then you open it here.' : 'An admin of this factory sets it up.') : 'See and use its screen, in its Desktop tab.')}>
          {missing ? (
            admin ? (
              <Button onClick={setUp} disabled={!factory.online} data-factory-desktop-setup>
                Set Up Desktop
              </Button>
            ) : null
          ) : (
            <Button icon="screenShare" onClick={open} disabled={!factory.online || there === 'checking'}>
              Open Desktop
            </Button>
          )}
        </Row>
      </div>
    </Group>
  );
}
