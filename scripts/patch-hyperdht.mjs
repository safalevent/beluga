// Patches hyperdht's dialing side so a phone reaches a computer on its own hotspot.
//
// hyperdht tries a peer's LAN address only when both sides have the same public IP. On a phone's
// hotspot (Wi-Fi, USB or Bluetooth tethering) the phone's own traffic and the tethered computer's
// traffic often leave the carrier from different public IPs, so the LAN try never runs and the
// hole punch through carrier NAT fails. The patch also tries the LAN address when the computer
// sent a private address in one of our own /24 subnets. That try races the hole punch as before,
// so a wrong guess costs one ping. The computer's side needs no change: it takes the first packet
// from any address.
//
// Runs after `npm install` (root postinstall) and before the phone's worklet is bundled
// (packages/companion/scripts/bundle-worklet.mjs). It patches each hyperdht copy it finds, once.
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export const MARKER = 'belugaSharesLan';

const ANCHOR = 'if (c.lan && relayed && clientAddress.host === serverAddress.host) {';
const PATCHED = `if (c.lan && relayed && (clientAddress.host === serverAddress.host || ${MARKER}(c, payload))) {`;
const HELPER = `
// Beluga patch (scripts/patch-hyperdht.mjs): a phone's hotspot puts the phone and the computer on
// one LAN behind different public IPs. Try the LAN too when the server sent a private address in
// one of our own /24 subnets.
function ${MARKER}(c, payload) {
  const { isPrivate, isReserved } = require('bogon')
  const mine = Holepuncher.localAddresses(c.dht.io.serverSocket)
  for (const r of payload.addresses4 || []) {
    if (isReserved(r.host) || !isPrivate(r.host) || /^(127|169\\.254)\\./.test(r.host)) continue
    const b = r.host.split('.')
    for (const m of mine) {
      const a = m.host.split('.')
      if (a[0] === b[0] && a[1] === b[1] && a[2] === b[2]) return true
    }
  }
  return false
}
`;

/** connect.js with the patch applied; the same text when it already is; undefined when the anchor is gone. */
export function patchConnect(source) {
  if (source.includes(MARKER)) return source;
  if (!source.includes(ANCHOR)) return undefined;
  return source.replace(ANCHOR, PATCHED) + HELPER;
}

/** Patch the hyperdht copies under these roots. Returns what happened to each. */
export function patchAll(roots) {
  const results = [];
  for (const root of roots) {
    const file = join(root, 'node_modules/hyperdht/lib/connect.js');
    if (!existsSync(file)) continue;
    const before = readFileSync(file, 'utf8');
    const after = patchConnect(before);
    if (after === undefined) results.push({ file, result: 'anchor-missing' });
    else if (after === before) results.push({ file, result: 'already' });
    else {
      writeFileSync(file, after);
      results.push({ file, result: 'patched' });
    }
  }
  return results;
}

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  for (const { file, result } of patchAll([repo, join(repo, 'packages/companion')])) {
    // Never fail an install: tests/patch-hyperdht.test.ts fails instead when hyperdht changed.
    if (result === 'anchor-missing') console.warn(`patch-hyperdht: ${file} changed upstream; phones on a hotspot may not connect. Update scripts/patch-hyperdht.mjs.`);
  }
}
