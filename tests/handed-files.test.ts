import { existsSync, mkdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { decideTool } from '../src/agent/policy.js';
import { handOver, landHanded, packHanded } from '../src/core/handed-files.js';
import { belugaHome } from '../src/core/home.js';

/** One agent's words for another name files only the first can find: they are kept, and named by the copies. */

const home = realpathSync(((): string => (mkdirSync(belugaHome(), { recursive: true }), belugaHome()))());
const chat = path.join(home, 'chats', 'chat-checker');
const put = (rel: string, text = rel): string => {
  const at = path.join(chat, rel);
  mkdirSync(path.dirname(at), { recursive: true });
  writeFileSync(at, text);
  return at;
};
const hand = (text: string, holder = 'plan-1'): string => handOver(text, { home, holder, from: [undefined, chat] });
const keptIn = (text: string): string[] => text.split(/[`\s()]+/).filter((w) => w.startsWith(path.join(home, 'proof')));
const own = { cwd: '/work/proj', roots: ['/work/proj'], autoEdit: false, scope: 'full' as const, dotenv: true, yourRun: true };

describe('files one agent hands to another', () => {
  it('a checker’s screenshots open for the next agent, also once its chat is gone', () => {
    const abs = put('.beluga/scratch/check/after.png', 'after');
    put('.beluga/scratch/with space.png', 'space');
    put('.beluga/scratch/run.log', 'log');
    const out = hand(`1. ✗ Wrong colour: ${abs}. See \`.beluga/scratch/run.log\`, ![x](scratch/check/after.png) and "with space.png".\n2. ✓ src/app.ts`);
    rmSync(chat, { recursive: true, force: true });
    const kept = keptIn(out);
    expect(kept).toHaveLength(3);
    for (const w of kept) expect(decideTool('Read', { file_path: w.replace(/\.$/, '') }, own)).toBe('allow');
    expect(readFileSync(kept[1]!.replace(/,$/, ''), 'utf8')).toBe('log');
    expect(out).toMatch(/"[^"]*-with space\.png"/);
    expect(out).toContain('2. ✓ src/app.ts');
    // Handed on again as it is.
    expect(hand(out)).toBe(out);
  });

  it('a folder of screenshots is listed file by file; all of scratch is not', () => {
    put('.beluga/scratch/shots/a.png', 'a');
    put('.beluga/scratch/shots/b.png', 'b');
    expect(keptIn(hand('Screenshots are in .beluga/scratch/shots/.'))).toHaveLength(2);
    // A check's notes pass through twice.
    const once = hand('Screenshots are in .beluga/scratch/shots/.');
    expect(hand(once)).toBe(once);
    expect(hand('Look in .beluga/scratch/')).toBe('Look in .beluga/scratch/');
  });

  it('what tells the other agent to do something stays as written, with the copies under it', () => {
    put('.beluga/scratch/notes.md', 'n');
    const ask = 'Append your findings to .beluga/scratch/notes.md.';
    const out = handOver(ask, { home, holder: 'chat-1', from: [chat], asks: true });
    expect(out.startsWith(`${ask}\n\n`)).toBe(true);
    expect(out).toContain(`- .beluga/scratch/notes.md: ${path.join(home, 'proof', 'chat-1')}`);
    expect(handOver('Fix the tests', { home, holder: 'chat-1', from: [chat], asks: true })).toBe('Fix the tests');
  });

  it('never a secret, a private file of Beluga’s, or a project’s own file', () => {
    put('.beluga/scratch/.env', 'KEY=1');
    put('.beluga/scratch/id_rsa', 'k');
    put('docs/notes.md');
    writeFileSync(path.join(home, 'daemon.json'), '{"token":"t"}');
    for (const named of ['.beluga/scratch/.env', '.beluga/scratch/id_rsa', 'docs/notes.md', path.join(home, 'daemon.json'), '.beluga/scratch/../../../../daemon.json', 'https://x.dev/.beluga/scratch/a.png']) expect(hand(`see ${named}`)).toBe(`see ${named}`);
  });

  it.skipIf(process.platform === 'win32')('a link in scratch that leads out is not followed', () => {
    put('.beluga/scratch/ok.txt');
    writeFileSync(path.join(home, 'daemon.json'), '{"token":"t"}');
    symlinkSync(path.join(home, 'daemon.json'), path.join(chat, '.beluga/scratch/token.json'));
    expect(hand('see .beluga/scratch/token.json')).toBe('see .beluga/scratch/token.json');
  });

  it('go along when the plan moves to another computer, never outside its folder', () => {
    put('.beluga/scratch/moved.png', 'moved');
    const plan = { runs: { m1: { check: { notes: hand('✗ .beluga/scratch/moved.png', 'plan-move') } } } };
    const brief = { id: 'i_1', brief: { goal: hand('Fix .beluga/scratch/moved.png', 'i_1') } };
    const [carry, task] = packHanded(home, 'move', ['i_1']);
    const there = path.join(home, 'other-computer');
    const here = landHanded([{ ...carry!, files: [...carry!.files, { name: '../../evil.png', data: '' }] }, task!], there, (t) => (t ? 'i_2' : 'plan-move'));
    const at = here(plan).runs.m1.check.notes.slice(2);
    expect(here(brief).brief.goal).toContain(path.join(there, 'proof', 'i_2'));
    expect(at.startsWith(path.join(there, 'proof', 'plan-move'))).toBe(true);
    expect(readFileSync(at, 'utf8')).toBe('moved');
    expect(existsSync(path.join(there, 'evil.png'))).toBe(false);
  });
});
