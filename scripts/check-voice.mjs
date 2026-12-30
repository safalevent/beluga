#!/usr/bin/env node
// Does this computer write down speech? The voice model comes as it does for people (about 100 MB, checked
// by its hash) into a temporary folder, and writes down one recording each in English, Turkish and Italian, and one
// in German, which it must refuse. With the desktop app's own bundle, run it with the Node in it too:
//   node scripts/check-voice.mjs [--daemon packages/mac/src-tauri/resources/daemon]
// (--daemon: the folder with dist/ and native/; default: this repository, after npm run build)
import { copyFileSync, existsSync, mkdtempSync, rmSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const root = path.resolve(import.meta.dirname, '..');
const daemon = path.resolve(process.argv.includes('--daemon') ? process.argv[process.argv.indexOf('--daemon') + 1] : root);
const { LocalVoice } = await import(pathToFileURL(path.join(daemon, 'dist/core/voice.js')).href);

const dir = mkdtempSync(path.join(os.tmpdir(), 'beluga-check-voice-'));
const voice = new LocalVoice(() => path.join(dir, 'voice'));
const problems = [];
const say = (ok, line) => {
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${line}`);
  if (!ok) problems.push(line);
};
const write = async (name, language) => {
  const wav = path.join(dir, `${name}.wav`);
  copyFileSync(path.join(root, 'native/tinyasr/check', `${name}.wav`), wav);
  const said = await voice.transcribe(wav, { language });
  if (existsSync(wav)) say(false, `${name}: the recording is still there`);
  return said;
};

try {
  console.log(`${process.platform} ${process.arch}, Node ${process.version}`);
  await voice.prepare();
  for (;;) {
    const [m] = (await voice.status()).models;
    if (m.ready) break;
    if (m.error) throw new Error(m.error);
    await new Promise((r) => setTimeout(r, 500));
  }
  for (const [name, words] of [['en', /political chatter/i], ['tr', /yangını/i], ['it', /riuscite a domare il fuoco/i]]) {
    for (const language of [name, 'auto']) {
      const r = await write(name, language);
      say(words.test(r.text) && r.language === name, `${name} (told ${language}), ${r.ms} ms: ${r.text || r.missed?.why}`);
    }
  }
  const de = await write('de', 'auto');
  say(!de.text && de.missed?.language === 'de', `de (told auto): ${de.text || de.missed?.why}`);
} finally {
  await voice.close();
  rmSync(dir, { recursive: true, force: true });
}
if (problems.length) process.exit(1);
