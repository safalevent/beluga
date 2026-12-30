import { CryptoDigestAlgorithm, digest } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { TINYASR_BYTES, TINYASR_FILES, TINYASR_FOLDER } from '../../../../src/shared/voice-models';
import { closeSpeech } from './engine';
import { TINYASR_PAGE } from './page.generated';

/** TinyASR's model on this phone: got once, each file checked by its hash, in the app's documents. */

const voice = (): Directory => new Directory(Paths.document, 'voice');
const folder = (): Directory => new Directory(voice(), TINYASR_FOLDER);
const PAGE = 'engine.html';

const missing = (): typeof TINYASR_FILES =>
  TINYASR_FILES.filter((f) => {
    const its = new File(folder(), f.name);
    return !its.exists || its.size !== f.bytes;
  });
export const speechModelReady = (): boolean => !missing().length;

const hex = (b: ArrayBuffer): string => Array.from(new Uint8Array(b), (x) => x.toString(16).padStart(2, '0')).join('');

let getting: { readonly done: Promise<void>; readonly heard: Set<(p: number) => void> } | undefined;
/** Get it (one download, whoever asks). Each file goes to a part file first, so one cut short never looks ready. */
export function getSpeechModel(onProgress: (p: number) => void): Promise<void> {
  if (speechModelReady()) return Promise.resolve();
  if (getting) {
    getting.heard.add(onProgress);
    return getting.done;
  }
  const heard = new Set([onProgress]);
  const done = (async () => {
    if (!folder().exists) folder().create({ intermediates: true });
    const want = missing();
    let got = TINYASR_BYTES - want.reduce((n, f) => n + f.bytes, 0);
    for (const f of want) {
      const part = new File(folder(), `${f.name}.part`);
      if (part.exists) part.delete();
      await File.downloadFileAsync(f.url, part, { onProgress: (e) => heard.forEach((tell) => tell((got + e.bytesWritten) / TINYASR_BYTES)) });
      if (hex(await digest(CryptoDigestAlgorithm.SHA256, await part.bytes())) !== f.sha256) {
        part.delete();
        throw new Error('The voice model came damaged. Try again on a steadier connection.');
      }
      const its = new File(folder(), f.name);
      if (its.exists) its.delete();
      part.move(its);
      got += f.bytes;
    }
  })().finally(() => (getting = undefined));
  getting = { done, heard };
  return done;
}

/** Take it off the phone (Settings › Voice). */
export function removeSpeechModel(): void {
  closeSpeech();
  if (folder().exists) folder().delete();
}

/** What Whisper and Parakeet left here (up to 1 GB): nothing in the app reads it any more. By name, and nothing else. */
const LEFT = ['ggml-base-q5_1.bin', 'ggml-large-v3-turbo-q5_0.bin', 'ggml-parakeet-tdt-0.6b-v3-q4_0.bin'];
export function removeOldModels(): void {
  for (const name of LEFT.flatMap((n) => [n, `${n}.part`])) {
    const f = new File(voice(), name);
    if (f.exists) f.delete();
  }
}

let written = false;
/** The page beside the model's files, as this version of the app has it. */
export function speechPage(): { readonly uri: string; readonly folder: string } {
  const f = new File(folder(), PAGE);
  if (!written || !f.exists) {
    f.write(TINYASR_PAGE);
    written = true;
  }
  return { uri: f.uri, folder: folder().uri };
}
