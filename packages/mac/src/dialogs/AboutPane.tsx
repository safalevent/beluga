import { Button } from '../components/ui.js';
import { useApp, useBeluga } from '../lib/beluga.js';
import { APP_VERSION, webServed } from '../lib/boot.js';
import { revealInFinder } from '../lib/files.js';
import { revealLabel } from '../lib/os-words.js';
import { GITHUB_URL } from '../lib/support.js';
import { openExternal } from '../lib/system.js';
import { ReportProblemRow } from './ReportProblemRow.js';
import { MaintainerChip } from './SupportSheets.js';
import { UpdateAboutRow } from './UpdateSettings.js';
import { Group, Row } from './settings-controls.js';

/** Settings › About: versions, the log, and getting help. */
export function AboutPane() {
  const { client } = useBeluga();
  const home = useApp((st) => st.home);
  const logPath = `${home}/.beluga/logs/daemon.log`;
  return (
    <>
      <Group>
        <Row label="Version">{APP_VERSION}</Row>
        {webServed() ? null : <UpdateAboutRow />}
        <Row label="Background service">{client.daemonVersion}</Row>
        <Row label="Log" detail="~/.beluga/logs/daemon.log">
          <Button size="small" onClick={() => void client.api.local.openFolder(logPath)}>
            Open in Console
          </Button>
          <Button size="small" variant="quiet" onClick={() => void revealInFinder(client, logPath)}>
            {revealLabel()}
          </Button>
        </Row>
        <Row label="Other people’s work in Beluga" detail="TinyASR (Apache 2.0) and Silero VAD (MIT) write down speech on your computer.">
          <Button size="small" onClick={() => void openExternal(`${GITHUB_URL}/blob/main/native/tinyasr/NOTICE.md`)}>
            Licenses
          </Button>
        </Row>
        <ReportProblemRow />
      </Group>
      <Group title="Support Beluga">
        <Row label="Beluga is free, and a passion project" detail={
            <>
              Built and maintained by <MaintainerChip />. Stars are how other developers find it.
            </>
          }>
          <Button size="small" icon="star" onClick={() => void openExternal(GITHUB_URL)}>
            Star on GitHub
          </Button>
        </Row>
      </Group>
    </>
  );
}
