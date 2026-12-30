import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { encodeProjectDir } from '../src/agent/runtime/claude/claude-sessions.js';
import { tempFiles, tempOutputs } from '../src/core/claude-code/temp-outputs.js';

/** What a chat's agent saved in the temp folder: only what it named, and the pictures beside those. */
describe("a chat's files in the temp folder", () => {
  const now = Date.now();
  let base: string;
  let root: string;
  let cwd: string;
  const file = (p: string, at = now): string => {
    mkdirSync(path.dirname(p), { recursive: true });
    writeFileSync(p, 'x');
    utimesSync(p, at / 1000, at / 1000);
    return p;
  };
  const ref = (p: string) => ({ path: p, how: 'read' as const, ts: now });

  beforeEach(() => {
    base = realpathSync(mkdtempSync(path.join(os.tmpdir(), 'beluga-temp-outputs-')));
    root = path.join(base, 'tmp');
    cwd = path.join(base, 'app');
    mkdirSync(root);
    mkdirSync(cwd);
  });
  afterEach(() => rmSync(base, { recursive: true, force: true }));

  it('lists what it named and new pictures beside those, not other folders, older pictures or text it never named', async () => {
    const shot = file(path.join(root, 'demo/shots/01.png'));
    const next = file(path.join(root, 'demo/shots/02.png'), now + 1000);
    const log = file(path.join(root, 'demo/run.log'), now - 1000);
    file(path.join(root, 'demo/shots/old.png'), now - 86_400_000);
    file(path.join(root, 'demo/shots/notes.txt'));
    file(path.join(root, 'demo/other/03.png'));
    const top = file(path.join(root, 'top.png'), now - 2000);
    file(path.join(root, 'someone-elses.png'));
    const got = await tempFiles([ref(shot), ref(log), ref(top), ref(path.join(root, 'gone.png'))], { cwd, roots: [root] });
    expect(got.map((f) => f.path)).toEqual([next, shot, log, top]);
  });

  it("leaves out secrets, apps' and projects' own files, and what is outside the temp folder", async () => {
    file(path.join(root, 'home/identity.json'));
    file(path.join(root, 'repo/package.json'));
    file(path.join(root, 'repo/icons/b.png'));
    const named = file(path.join(root, 'repo/icons/a.png'));
    const refused = [file(path.join(root, 'home/settings.json')), path.join(root, 'home/identity.json'), file(path.join(root, 'repo/README.md')), file(path.join(root, '.ssh/key.txt')), file(path.join(base, 'elsewhere.png')), file(path.join(cwd, 'mine.png'))];
    const got = await tempFiles([ref(named), ...refused.map(ref)], { cwd, roots: [root] });
    expect(got.map((f) => f.path)).toEqual([named]);
  });

  // Not on Windows: making a link needs a permission there.
  it.skipIf(process.platform === 'win32')('never follows a link out of the temp folder', async () => {
    const outside = file(path.join(base, 'private.png'));
    const shot = file(path.join(root, 'shots/a.png'));
    symlinkSync(outside, path.join(root, 'shots/b.png'));
    symlinkSync(base, path.join(root, 'out'));
    const got = await tempFiles([ref(shot), ref(path.join(root, 'shots/b.png')), ref(path.join(root, 'out/private.png'))], { cwd, roots: [root] });
    expect(got.map((f) => f.path)).toEqual([shot]);
  });

  it("reads the chat's own transcript: its tool calls, not what a result lists", async () => {
    const shot = file(path.join(root, 'shots/a.png'));
    const other = file(path.join(root, 'theirs/b.png'));
    const home = path.join(base, 'claude');
    const entry = (type: string, content: unknown): string => JSON.stringify({ type, timestamp: new Date(now).toISOString(), cwd, message: { role: type, content: [content] } });
    const transcript = path.join(home, 'projects', encodeProjectDir(cwd), 's1.jsonl');
    file(transcript);
    writeFileSync(transcript, `${entry('assistant', { type: 'tool_use', id: 't1', name: 'Read', input: { file_path: shot } })}\n${entry('user', { type: 'tool_result', tool_use_id: 't1', content: [{ type: 'text', text: other }] })}\n`);
    expect((await tempOutputs(cwd, 's1', home)).map((f) => f.path)).toEqual([shot]);
    expect(await tempOutputs(cwd, undefined, home)).toEqual([]);
  });
});
