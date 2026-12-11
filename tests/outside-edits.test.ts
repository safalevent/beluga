import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { OutsideGrants, editFolderOf, outsideEditTitle } from '../src/core/outside-edits.js';

const made: string[] = [];
const scratch = (): string => {
  const dir = mkdtempSync(path.join(tmpdir(), 'outside-'));
  made.push(dir);
  return dir;
};
afterEach(() => made.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })));

describe('edits outside the shared folders (BLG-1244)', () => {
  it('an Always covers the git repository the file is in, else its own folder', () => {
    const repo = scratch();
    mkdirSync(path.join(repo, '.git'));
    mkdirSync(path.join(repo, 'docs'));
    expect(editFolderOf(path.join(repo, 'docs', 'README.md'))).toBe(repo);
    const loose = scratch();
    expect(editFolderOf(path.join(loose, 'notes.md'))).toBe(loose);
  });

  it('an Always is for one requester and one folder', () => {
    const repo = scratch();
    const other = scratch();
    writeFileSync(path.join(repo, 'README.md'), '');
    const grants = new OutsideGrants();
    grants.grant('roberto', repo);
    expect(grants.allows('roberto', path.join(repo, 'README.md'))).toBe(true);
    expect(grants.allows('roberto', path.join(repo, 'src', 'new.ts'))).toBe(true);
    expect(grants.allows('roberto', path.join(other, 'README.md'))).toBe(false);
    expect(grants.allows('mia', path.join(repo, 'README.md'))).toBe(false);
    expect(grants.allows('roberto', `${repo}-evil/README.md`)).toBe(false);
  });

  it('the card names the file, its folder and what Always means', () => {
    const title = outsideEditTitle('Roberto wants to', '/Users/r/ratel-platform/README.md', '/Users/r/ratel-platform');
    expect(title).toBe('Roberto wants to edit README.md in ratel-platform, outside your shared folders (Always: in ratel-platform, for them, until Beluga quits)');
  });
});
