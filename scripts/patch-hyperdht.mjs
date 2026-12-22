// Two patches to hyperdht.
//
// 1. Its dialing side, so a phone reaches a computer on its own hotspot.
//
// hyperdht tries a peer's LAN address only when both sides have the same public IP. On a phone's
// hotspot (Wi-Fi, USB or Bluetooth tethering) the phone's own traffic and the tethered computer's
// traffic often leave the carrier from different public IPs, so the LAN try never runs and the
// hole punch through carrier NAT fails. The patch also tries the LAN address when the computer
// sent a private address in one of our own /24 subnets. That try races the hole punch as before,
// so a wrong guess costs one ping. The computer's side needs no change: it takes the first packet
// from any address.
//
// 2. Links between two computers at one address (one LAN, one NAT, one computer) that open but carry
// nothing for 13 s (BLG-1724). hyperdht tries the LAN and a hole punch at once. A node that just
// learned it has no firewall sent its punch without its addresses; the other side can't punch that, so
// it gives up and drops the stream the LAN try may have just opened. This is the one line of
// https://github.com/holepunchto/hyperdht/pull/308, on top of 6.35.1 (#283, the other half): once a
// release has it, take patchNat out.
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

const NAT_ANCHOR = 'if (this.firewall === FIREWALL.CONSISTENT) {\n      this.addresses = []';
const NAT_PATCHED = 'if (this.firewall === FIREWALL.CONSISTENT || this.firewall === FIREWALL.OPEN) {\n      this.addresses = []';

/** nat.js with the patch applied; the same text when it already is (by us or upstream); undefined when the anchor is gone. */
export function patchNat(source) {
  if (source.includes(NAT_PATCHED)) return source;
  return source.includes(NAT_ANCHOR) ? source.replace(NAT_ANCHOR, NAT_PATCHED) : undefined;
}

const PATCHES = [
  { file: 'connect.js', patch: patchConnect, without: 'phones on a hotspot may not connect' },
  { file: 'nat.js', patch: patchNat, without: 'links to a computer on the same network may stall for 13 s' },
];

/** Patch the hyperdht copies under these roots. Returns what happened to each. */
export function patchAll(roots) {
  const results = [];
  for (const { root, file: name, patch, without } of roots.flatMap((root) => PATCHES.map((p) => ({ root, ...p })))) {
    const file = join(root, 'node_modules/hyperdht/lib', name);
    if (!existsSync(file)) continue;
    const before = readFileSync(file, 'utf8');
    const after = patch(before);
    if (after === undefined) results.push({ file, result: 'anchor-missing', without });
    else if (after === before) results.push({ file, result: 'already', without });
    else {
      writeFileSync(file, after);
      results.push({ file, result: 'patched', without });
    }
  }
  return results;
}

const repo = join(dirname(fileURLToPath(import.meta.url)), '..');

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  for (const { file, result, without } of patchAll([repo, join(repo, 'packages/companion')])) {
    // Never fail an install: tests/patch-hyperdht.test.ts fails instead when hyperdht changed.
    if (result === 'anchor-missing') console.warn(`patch-hyperdht: ${file} changed upstream; ${without}. Update scripts/patch-hyperdht.mjs.`);
  }
}
