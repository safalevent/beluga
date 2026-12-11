import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideTool, denyReason } from '../src/agent/policy.js';
import { attachmentsDir, isPasteFile, pastesDir, pastesNamedIn, savePastedText } from '../src/core/attachments.js';
import { belugaHome } from '../src/core/home.js';
import { withSentFiles } from '../src/core/sent-files.js';
import { pastedWords } from '../packages/mac/src/chat/pasted-text.js';

/**
 * BLG-1248: a long paste goes as a file in ~/.beluga/attachments/pastes, named in the message. The
 * run it went to reads that file; every other file in Beluga's folder stays refused.
 */
describe('a long paste Beluga kept for your message', () => {
  const text = Array.from({ length: 142 }, (_, i) => `flag_${i}: on`).join('\n');
  const own = { cwd: '/work/proj', roots: ['/work/proj'], autoEdit: false, scope: 'full' as const, dotenv: true, yourRun: true };

  const setup = async (): Promise<{ file: string; other: string; message: string; pastes: Set<string> }> => {
    const file = (await savePastedText(text)).path;
    const other = (await savePastedText('someone else’s paste')).path;
    const message = `What flags are off?\n\n${pastedWords(text, file)}`;
    return { file, other, message, pastes: new Set(pastesNamedIn(message)) };
  };

  it('the message names it, and your own run reads it with no block, also at folder reach', async () => {
    const { file, pastes } = await setup();
    expect([...pastes]).toEqual([realpathSync(file)]);
    expect(decideTool('Read', { file_path: file }, { ...own, pastes })).toBe('allow');
    expect(decideTool('Read', { file_path: file }, { ...own, scope: 'folder', pastes })).toBe('allow');
  });

  it('a paste the message did not name, another file in attachments/ and Beluga’s own files stay refused; a key asks you', async () => {
    const { file, other, pastes } = await setup();
    expect(decideTool('Read', { file_path: other }, { ...own, pastes })).toBe('deny');
    expect(decideTool('Read', { file_path: file }, own)).toBe('deny');
    writeFileSync(path.join(attachmentsDir(), 'notes.txt'), 'x');
    expect(decideTool('Read', { file_path: path.join(attachmentsDir(), 'notes.txt') }, { ...own, pastes })).toBe('deny');
    // Beluga's own credentials (the daemon token, the identity key) stay refused; a real key asks you, once (BLG-1251).
    for (const secret of ['daemon.json', 'identity.json']) {
      writeFileSync(path.join(belugaHome(), secret), '{}');
      expect(decideTool('Read', { file_path: path.join(belugaHome(), secret) }, { ...own, pastes })).toBe('deny');
    }
    expect(decideTool('Read', { file_path: path.join(process.env.HOME ?? '/', '.ssh', 'id_ed25519') }, { ...own, pastes })).toBe('secret');
  });

  it('only Read, only right in the pastes folder, never a way out', async () => {
    const { file, pastes } = await setup();
    expect(decideTool('Write', { file_path: file }, { ...own, pastes })).toBe('deny');
    expect(decideTool('Grep', { pattern: 'x', path: pastesDir() }, { ...own, pastes })).toBe('deny');
    expect(decideTool('LS', { path: pastesDir() }, { ...own, pastes })).toBe('deny');
    expect(decideTool('Read', { file_path: `${pastesDir()}/../../daemon.json` }, { ...own, pastes })).toBe('deny');
    // A paste name that isn't Beluga's own, or one a level down.
    mkdirSync(path.join(pastesDir(), 'deeper'), { recursive: true });
    writeFileSync(path.join(pastesDir(), 'deeper', 'pasted-1.txt'), 'x');
    writeFileSync(path.join(pastesDir(), 'notes.txt'), 'x');
    expect(isPasteFile(path.join(pastesDir(), 'deeper', 'pasted-1.txt'))).toBe(false);
    expect(isPasteFile(path.join(pastesDir(), 'notes.txt'))).toBe(false);
    const named = new Set(pastesNamedIn(`\`${path.join(pastesDir(), 'deeper', 'pasted-1.txt')}\`\n\`${path.join(pastesDir(), 'notes.txt')}\``));
    expect(named.size).toBe(0);
  });

  // Symlinks need privileges on Windows.
  it.skipIf(process.platform === 'win32')('a link named like a paste is judged where it really points', async () => {
    await setup();
    const outside = mkdtempSync(path.join(tmpdir(), 'paste-out-'));
    writeFileSync(path.join(outside, 'private.txt'), 'x');
    const link = path.join(pastesDir(), 'pasted-link.txt');
    rmSync(link, { force: true });
    symlinkSync(path.join(belugaHome(), 'daemon.json'), link);
    const pastes = new Set(pastesNamedIn(`\`${link}\``));
    expect(pastes.size).toBe(0);
    expect(decideTool('Read', { file_path: link }, { ...own, pastes: new Set([link]) })).toBe('deny');
  });

  it("someone else's run keeps today's rules, even when told the path", async () => {
    const { file, pastes } = await setup();
    const friend = { cwd: '/work/proj', roots: ['/work/proj'], autoEdit: false, scope: 'folder' as const };
    expect(decideTool('Read', { file_path: file }, { ...friend, pastes })).toBe('deny');
    expect(decideTool('Read', { file_path: file }, { ...friend, scope: 'full', dotenv: true, pastes })).toBe('deny');
    expect(denyReason('Read', { file_path: file }, friend)).toMatch(/Beluga's own folder/);
  });

  it('is copied into the scratch folder like an image, and the message says where', async () => {
    const { file, message } = await setup();
    const ws = realpathSync(mkdtempSync(path.join(tmpdir(), 'paste-ws-')));
    const out = withSentFiles(message, 'me', ws, '.beluga/scratch/sent');
    const copy = path.join(ws, '.beluga/scratch/sent', path.basename(file));
    expect(readFileSync(copy, 'utf8')).toBe(text);
    expect(out).toContain(`\`.beluga/scratch/sent/${path.basename(file)}\``);
  });
});
