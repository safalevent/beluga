import type { FactoryView } from '@beluga/shared/factory.js';
import { Button } from '../../components/ui.js';
import { Group, Row } from '../../dialogs/settings-controls.js';
import { useActions } from '../../lib/actions.js';
import { useBeluga } from '../../lib/beluga.js';
import { onMachine } from '../../machines/pane-model.js';
import { factoryMachineId } from '../../machines/runs-on-model.js';

/**
 * The factory page's Files (BLG-1664): one way in to its project folders and the items you may see,
 * in Files. An item's own folder is in its Files tab, so no item is listed here (BLG-1732). The factory
 * checks every path (factory/file-access.ts).
 */
export function FilesGroup({ factory }: { readonly factory: FactoryView }) {
  const actions = useActions();
  const { ui } = useBeluga();
  const browse = (): void => {
    ui.patch({ settings: undefined });
    actions.run({ type: 'view', view: onMachine(factoryMachineId(factory), { kind: 'files' }) });
  };
  return (
    <Group title="Files">
      <div data-factory-files>
        <Row label="Its Projects" detail={`The project folders on ${factory.name}, and the items you may see. Nothing else of its disk.`}>
          <Button icon="folder" onClick={browse} disabled={!factory.online}>
            Browse Files
          </Button>
        </Row>
      </div>
    </Group>
  );
}
