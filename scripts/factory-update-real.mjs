// Inside the Linux test container, as the factory's user (scripts/linux-test.sh --factory with
// BELUGA_CHANNEL=pre, BLG-1651): send a server file to this factory with the same code the admin's Mac
// uses (update-send.ts), over the daemon's API as its admin, then wait for it to restart on the new version.
//   node factory-update-real.mjs <server root> <folder with pre-out/> <expected version>
const [root, folder, want] = process.argv.slice(2);
const { callDaemon } = await import(`${root}/daemon/dist/cli/daemon-call.js`);
const { sendBuild, sendingTo, serverBuilds } = await import(`${root}/daemon/dist/factory/update-send.js`);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const [f] = await callDaemon('factory.list');
const builds = serverBuilds([folder]);
if (!builds.length) throw new Error(`No server file in ${folder}/pre-out`);
console.log(`Sending ${builds[0].name} (${Math.round(builds[0].size / 1048576)} MB) to ${f.name}, on Beluga ${f.version}…`);
sendBuild(f.id, builds[0].path, builds, (step) => callDaemon('factory.update', f.id, step));
while (sendingTo(f.id)?.state === 'sending') await sleep(200);
if (sendingTo(f.id)) throw new Error(sendingTo(f.id).words);
for (let i = 0; i < 120; i++) {
  const s = await callDaemon('factory.update', f.id, { kind: 'status' }).catch((err) => ({ state: 'away', words: String(err.message ?? err) }));
  console.log(`  ${s.state}: ${s.words}`);
  if (s.state === 'done' && s.version === want) process.exit(0);
  if (s.state === 'failed' || s.state === 'needsSudo') process.exit(1);
  await sleep(2000);
}
process.exit(1);
