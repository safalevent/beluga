// Installs agents for real, the way Beluga's Install does, and says how it went:
//   npx tsx scripts/try-agent-install.mts codex copilot
// It changes this account (programs in your home folder, your PATH): meant for CI (agent-installs.yml) or an
// empty HOME. Only what's under your home counts as installed, so a copy the system has doesn't hide a failure.
import os from 'node:os';
import * as registry from '../src/agent/runtime/registry.js';
import { AgentInstalls } from '../src/machines/agent-install/installer.js';

const ids = process.argv.slice(2);
const mine = (id: string): string | undefined => {
  const at = registry.agentProgram(id);
  return at?.toLowerCase().startsWith(os.homedir().toLowerCase()) ? at : undefined;
};
const installs = new AgentInstalls({ find: async (id) => mine(id), listed: async (id) => registry.listedInstall(id), installed: async () => undefined });

let failed = false;
await Promise.all(
  ids.map(async (id) => {
    if (!(await installs.start(id))) return void ((failed = true), console.log(`${id}: Beluga can't install it here`));
    let step = '';
    for (;;) {
      const run = installs.list().find((r) => r.id === id)!;
      if (run.step !== step) console.log(`${id}: ${(step = run.step)}`);
      if (run.state !== 'running') {
        console.log(`${id}: ${run.state} ${run.error ?? mine(id)}\n${run.output.slice(-1_500)}`);
        failed ||= run.state !== 'done';
        return;
      }
      await new Promise((done) => setTimeout(done, 250));
    }
  }),
);
process.exit(failed ? 1 : 0);
