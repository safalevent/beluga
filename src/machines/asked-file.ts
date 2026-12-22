import { execFile } from 'node:child_process';
import { promises as fs } from 'node:fs';
import path from 'node:path';
import { insideFolder } from '../agent/policy.js';

/**
 * A file an agent on a factory wants to put on this computer (BLG-1747): into your Downloads, or a
 * folder of a project. Never over a file that is there, never through a link out of that folder, and
 * never in a hidden folder, where a file can make a program run something (.git, .vscode, .husky).
 */

const HIDDEN = /[\p{Cc}\p{Cf}\u2028\u2029]|\s{3}/u;

export type FilePlace = { readonly file: string } | { readonly refused: string };

/** Where the file goes, when it may. `top`: the project's folder, or Downloads. */
export async function placeFor(top: string, folder: string | undefined, name: string): Promise<FilePlace> {
  if (HIDDEN.test(name) || HIDDEN.test(folder ?? '') || /[\\/:]/.test(name) || !name.trim()) return { refused: 'Give a plain file name, and the folder apart from it.' };
  const parts = [...(folder ?? '').split(/[\\/]/).filter((p) => p && p !== '.'), name];
  if (parts.some((p) => p.startsWith('.')) || path.isAbsolute(folder ?? '')) return { refused: 'It can go only in a folder of the project, or their Downloads: never a hidden file or folder, and never outside.' };
  const real = await fs.realpath(top).catch(() => undefined);
  const dir = real && (await fs.realpath(path.join(real, ...parts.slice(0, -1))).catch(() => undefined));
  if (!real || !dir || !insideFolder(real, dir) || path.relative(real, dir).split(path.sep).some((p) => p.startsWith('.'))) return { refused: 'There is no such folder there.' };
  const file = path.join(dir, name);
  return (await fs.lstat(file).catch(() => undefined)) ? { refused: 'There is a file of that name there already. Give another name.' } : { file };
}

/** Written only where nothing is; marked as downloaded, so a Mac checks it before it opens. */
export async function putFile(file: string, bytes: Buffer): Promise<void> {
  await fs.writeFile(file, bytes, { flag: 'wx', mode: 0o644 });
  if (process.platform !== 'darwin') return;
  const mark = `0081;${Math.floor(Date.now() / 1000).toString(16)};Beluga;`;
  await new Promise<void>((done) => void execFile('/usr/bin/xattr', ['-w', 'com.apple.quarantine', mark, file], { windowsHide: true }, () => done()));
}
