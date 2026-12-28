import { createRequire } from 'node:module';

/**
 * Import this in a test that starts the daemon. Without it the daemon joins the public peer network
 * (HyperDHT's own servers), and stopping it then takes 6 to 9 seconds. With no public servers to
 * reach, it stops at once and the test never leaves this computer. A test that links two peers passes
 * its own `bootstrap`, so this changes nothing for it.
 */
const { BOOTSTRAP_NODES } = createRequire(import.meta.url)('hyperdht/lib/constants.js') as { BOOTSTRAP_NODES: string[] };
BOOTSTRAP_NODES.length = 0;
