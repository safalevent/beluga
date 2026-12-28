import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, realpathSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { ShareService, isDenied, parseShareSpec, resolveInShare } from '../src/core/shares.js';

const root = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-share-')));
const outside = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'klaud-out-')));
mkdirSync(path.join(root, 'src'));
writeFileSync(path.join(root, 'src', 'a.ts'), 'export const a = 1;\n');
writeFileSync(path.join(root, 'README.md'), '# hi');
writeFileSync(path.join(root, '.env'), 'SECRET=1');
writeFileSync(path.join(root, 'bin.dat'), Buffer.from([1, 0, 2]));
writeFileSync(path.join(outside, 'secret.txt'), 'nope');
symlinkSync(outside, path.join(root, 'escape'));

const share = { name: 'proj', root, writable: false };
const svc = new ShareService([share]);

afterAll(() => svc.close());

describe('parseShareSpec', () => {
  // Not on Windows: POSIX paths in the fixtures.
  it.skipIf(process.platform === 'win32')('parses name, path and rw flag', () => {
    expect(parseShareSpec('web=./site:rw', '/tmp')).toEqual({ name: 'web', root: '/tmp/site', writable: true });
    expect(parseShareSpec('/a/b:ro', '/tmp')).toEqual({ name: 'b', root: '/a/b', writable: false });
    expect(parseShareSpec('.', '/tmp/my proj')).toEqual({ name: 'my_proj', root: '/tmp/my proj', writable: false });
  });
});

describe('isDenied', () => {
  it('blocks secrets and heavy folders', () => {
    for (const p of ['.env', 'a/.env.local', '.git/config', 'node_modules/x', 'k.pem', '.ssh/id_rsa', 'id_ed25519']) {
      expect(isDenied(p)).toBe(true);
    }
    expect(isDenied('src/env.ts')).toBe(false);
    expect(isDenied('.env.example')).toBe(false);
  });

  it('shows you your own .env files, and nothing else secret', () => {
    expect(isDenied('.env', true)).toBe(false);
    expect(isDenied('apps/web/.env.local', true)).toBe(false);
    for (const p of ['.ssh/.env', 'k.pem', '.ssh/id_rsa', '.git/config', 'node_modules/x/.env']) expect(isDenied(p, true)).toBe(true);
  });
});

describe('your own files', () => {
  it('lists and reads your .env, which friends never see', async () => {
    expect((await svc.list('proj', '')).map((e) => e.name)).not.toContain('.env');
    expect((await svc.list('proj', '', true)).map((e) => e.name)).toContain('.env');
    expect((await svc.read('proj', '.env', true)).content).toBe('SECRET=1');
    await expect(svc.read('proj', '.env')).rejects.toThrow('private');
  });
});

describe('resolveInShare', () => {
  it('resolves normal paths', () => {
    expect(resolveInShare(share, 'src/a.ts')).toBe(path.join(root, 'src', 'a.ts'));
    expect(resolveInShare(share, '/README.md')).toBe(path.join(root, 'README.md'));
  });

  it('blocks traversal, private files and symlink escapes', () => {
    expect(() => resolveInShare(share, '../etc/passwd')).toThrow(/traversal/);
    expect(() => resolveInShare(share, 'src/../../x')).toThrow(/traversal/);
    expect(() => resolveInShare(share, '.env')).toThrow(/private/);
    expect(() => resolveInShare(share, 'escape/secret.txt')).toThrow(/Symlink/);
  });
});

describe('ShareService', () => {
  it('lists directories (dirs first, private files and escaping links hidden)', async () => {
    const entries = await svc.list('proj', '');
    expect(entries.map((e) => e.name)).toEqual(['src', 'bin.dat', 'README.md']);
    expect(entries.find((e) => e.name === 'README.md')?.size).toBe(4);
  });

  it('reads text and flags binary', async () => {
    expect(await svc.read('proj', 'src/a.ts')).toEqual({ content: 'export const a = 1;\n', truncated: false });
    expect((await svc.read('proj', 'bin.dat')).content).toBe('[binary file]');
    await expect(svc.read('proj', 'src')).rejects.toThrow(/directory/);
    await expect(svc.read('nope', 'x')).rejects.toThrow(/No share/);
  });

  it('reads binary-safe chunks for downloads', async () => {
    const { data, total } = await svc.readChunk('proj', 'bin.dat', 1, 10);
    expect(total).toBe(3);
    expect([...data]).toEqual([0, 2]);
    await expect(svc.readChunk('proj', 'src', 0, 10)).rejects.toThrow(/folder/);
  });

  it('locates absolute paths inside shares', () => {
    expect(svc.locate(path.join(root, 'src', 'a.ts'))).toEqual({ share: 'proj', path: 'src/a.ts' });
    expect(svc.locate(path.join(outside, 'secret.txt'))).toBeUndefined();
    expect(svc.locate(path.join(root, '.env'))).toBeUndefined();
    expect(svc.infos).toEqual([{ name: 'proj', writable: false }]);
  });
});
